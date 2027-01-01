// src/server/payer/send.ts
//
// Sends XLM or USDC from a payer's HeyPay wallet to any Stellar address they
// choose: one payment, or the transaction that opens the address's account.
//
// A send cannot be undone, so three things hold whatever happens in between:
// the amount is on hold before anything is sent, one confirmed review sends at
// most once (`requestId`), and a send nobody could confirm keeps its hold until
// the reconcile job has looked it up. WalletTransfer is the one record of that.
import "server-only";
import type { CustodialWallet, WalletTransfer } from "@/generated/prisma/client";
import { isAssetEnabled, isIssuedAsset } from "@/lib/assets";
import { AppError, badRequest, conflict, notFound } from "@/lib/errors";
import { Decimal, dec, displayAsset } from "@/lib/money";
import { sendAssetSchema, type SendAsset, type SendMemo, type SendRefusal } from "@/lib/send";
import { stellarTxUrl } from "@/lib/stellar-explorer";
import { audit } from "@/server/auth/audit";
import { db } from "@/server/db";
import { captureUserEvent } from "@/server/observability/analytics";
import { captureException } from "@/server/observability/error-tracking";
import { oneAtATime } from "@/server/payments/idempotency";
import { STELLAR_BASE_FEE_XLM } from "@/server/payments/quote";
import { assetIssuer, isAssetConfigured } from "@/server/stellar/assets";
import { TxOutcomeUnknownError, walletService, type TransferResult } from "@/server/stellar/wallet";
import {
  debitAsset,
  getAssetBalances,
  lockWallet,
  releaseAsset,
  reserveAsset,
  spendHold,
} from "@/server/wallet/balances";
import { assertSpendable } from "./spendable";

/** What the network asks a new account to hold: two base reserves. */
const NEW_ACCOUNT_MIN_XLM = dec("1");

/** One send, as the payer confirmed it. */
export type SendInput = {
  asset: SendAsset;
  amount: Decimal;
  destination: string;
  memo: SendMemo | null;
};

/** One send as the payer confirmed it; `requestId` names that confirmation. */
type ConfirmedSend = SendInput & { userId: string; requestId: string };

export type SendPlan = SendInput & {
  feeXlm: Decimal;
  /** XLM the network keeps in the sending account. */
  lockedXlm: Decimal;
  /** The address has no account yet, and this send opens it. */
  opensAccount: boolean;
};

export type SendOutcome = {
  txHash: string;
  asset: SendAsset;
  amount: Decimal;
  destination: string;
};

/**
 * Sends are on unless WALLET_SEND_ENABLED is "false", which needs no deploy. Typed
 * in a hurry into the server's settings, it counts in any case, with quotes too.
 */
export function sendsAvailable(): boolean {
  const flag = (process.env.WALLET_SEND_ENABLED ?? "").replace(/[\s"']/g, "");
  return flag.toLowerCase() !== "false";
}

/** The assets a payer can send: the ones that are switched on, with a known issuer. */
export function sendableAssets(): SendAsset[] {
  return sendAssetSchema.options.filter((a) => isAssetEnabled(a) && isAssetConfigured(a));
}

function assertAvailable(asset: SendAsset): void {
  if (!sendsAvailable()) throw badRequest("Sending is not available right now.");
  if (!sendableAssets().includes(asset)) {
    throw badRequest(`Sending ${asset} is not available right now.`);
  }
}

function refused(reason: SendRefusal, message: string, details: object = {}): AppError {
  return conflict(message, { reason, ...details });
}

async function walletOf(userId: string): Promise<CustodialWallet> {
  const wallet = await db.custodialWallet.findUnique({ where: { userId } });
  if (!wallet) throw notFound("wallet not found");
  return wallet;
}

/**
 * Checks everything that can refuse a send before money moves, and says what it
 * would do. Throws a 409 with a `reason` when it is refused.
 */
export async function planSend(input: SendInput & { userId: string }): Promise<SendPlan> {
  assertAvailable(input.asset);
  return planFrom(await walletOf(input.userId), input);
}

async function planFrom(wallet: CustodialWallet, input: SendInput): Promise<SendPlan> {
  const { asset, amount, destination, memo } = input;
  if (destination === wallet.stellarPublicKey) {
    throw refused("own_address", "That is your own HeyPay address. Enter where to send it.");
  }
  if (isIssuedAsset(asset) && destination === assetIssuer(asset)) {
    throw refused(
      "asset_issuer",
      `That is the account that makes ${asset}. ${asset} sent there is destroyed.`,
    );
  }

  const [account, lockedXlm] = await Promise.all([
    walletService.inspectAccount(destination),
    walletService.lockedXlm(wallet.stellarPublicKey),
  ]);
  if (!account.exists) {
    if (isIssuedAsset(asset)) {
      throw refused(
        "account_missing",
        `This address is not open on Stellar yet, so it cannot receive ${asset}. Check the address with its owner.`,
      );
    }
    if (amount.lessThan(NEW_ACCOUNT_MIN_XLM)) {
      throw refused(
        "account_missing",
        `This address is new on Stellar. The first send to it must be at least ${NEW_ACCOUNT_MIN_XLM.toFixed()} XLM.`,
        { minXlm: NEW_ACCOUNT_MIN_XLM.toFixed(7) },
      );
    }
  } else if (!account.accepts(asset)) {
    throw refused(
      "destination_no_trustline",
      `This address cannot receive ${asset} yet. Its owner must add ${asset} to their wallet first.`,
      { asset },
    );
  }
  if (account.memoRequired && !memo) {
    throw refused(
      "memo_required",
      "This address needs a memo. Get it from the same place you got the address, then add it.",
    );
  }

  const feeXlm = STELLAR_BASE_FEE_XLM;
  await assertSpendable(db, wallet.id, { asset, amount, feeXlm, lockedXlm, to: "send" });
  return { asset, amount, destination, memo, feeXlm, lockedXlm, opensAccount: !account.exists };
}

/**
 * The most of each asset the payer can send, and the XLM that has to stay. While
 * the wallet holds USDC, one more fee is kept back from the XLM, or sending all
 * of the XLM would leave the USDC with no fee to follow it out.
 */
export async function sendable(
  userId: string,
): Promise<{ max: { asset: SendAsset; amount: Decimal }[]; lockedXlm: Decimal }> {
  const wallet = await walletOf(userId);
  const [balances, lockedXlm] = await Promise.all([
    getAssetBalances(db, wallet.id, sendableAssets()),
    walletService.lockedXlm(wallet.stellarPublicKey),
  ]);
  const holdsIssued = balances.some((b) => isIssuedAsset(b.asset) && b.cached.greaterThan(0));
  const feesKept = STELLAR_BASE_FEE_XLM.times(holdsIssued ? 2 : 1);
  return {
    lockedXlm,
    max: balances.map(({ asset, available }) => ({
      asset: asset as SendAsset,
      amount: isIssuedAsset(asset)
        ? available
        : Decimal.max(available.minus(lockedXlm).minus(feesKept), 0),
    })),
  };
}

/** Puts the amount and the fee on hold and writes the send down, all or nothing. */
async function hold(
  walletId: string,
  requestId: string,
  txHash: string,
  plan: SendPlan,
): Promise<WalletTransfer> {
  const { asset, amount, destination, memo, feeXlm, lockedXlm } = plan;
  return db.$transaction(async (tx) => {
    await lockWallet(tx, walletId);
    await assertSpendable(tx, walletId, { asset, amount, feeXlm, lockedXlm, to: "send" });
    await reserveAsset(tx, walletId, asset, amount);
    await reserveAsset(tx, walletId, "XLM", feeXlm);
    // Refused by its unique index when the same request is already on its way.
    return tx.walletTransfer.create({
      data: {
        walletId,
        requestId,
        txHash,
        asset,
        amount: amount.toFixed(7),
        heldFeeXlm: feeXlm.toFixed(7),
        destination,
        memoType: memo?.type ?? null,
        memo: memo?.value ?? null,
      },
    });
  });
}

/** How a send ended: sent, failed in a ledger (only its fee went), or in no ledger. */
type TransferEnd = "sent" | "failed" | "expired";

/**
 * Ends a send, once: records what a ledger took, or frees the holds when none
 * did (`result` null). Returns how it ended, or null when the request that sent
 * it, or a recovery run, already ended it.
 */
async function closeTransfer(
  transfer: WalletTransfer,
  result: TransferResult | null,
): Promise<TransferEnd | null> {
  const { walletId, asset, txHash } = transfer;
  const amount = dec(transfer.amount.toString());
  const heldFee = dec(transfer.heldFeeXlm.toString());
  const outcome: TransferEnd = !result ? "expired" : result.ok ? "sent" : "failed";

  return db.$transaction(async (tx) => {
    // The wallet before the send, as in `hold`: the other way round, the same
    // request made twice at once would have each waiting for the other.
    await lockWallet(tx, walletId);
    // Claimed first, so the holds are settled only once.
    const claim = await tx.walletTransfer.updateMany({
      where: { id: transfer.id, resolvedAt: null },
      data: { resolvedAt: new Date(), outcome, feeXlm: result?.feeXlm.toFixed(7) },
    });
    if (claim.count === 0) return null;
    if (!result) {
      await releaseAsset(tx, walletId, asset, amount);
      await releaseAsset(tx, walletId, "XLM", heldFee);
      return outcome;
    }
    // Neither entry claims the hash in `stellarTxHash`, which is unique: when the
    // address is another HeyPay wallet, the deposit there carries it, and may
    // have been written first.
    if (result.ok) {
      const after = await debitAsset(tx, walletId, asset, amount);
      await tx.walletTransaction.create({
        data: {
          walletId,
          type: "TRANSFER",
          asset,
          amount: amount.negated().toFixed(7),
          balanceAfter: after.toFixed(7),
          memo: `send ${txHash}`,
        },
      });
    } else {
      await releaseAsset(tx, walletId, asset, amount);
    }
    const xlmAfter = await spendHold(tx, walletId, "XLM", heldFee, result.feeXlm);
    await tx.walletTransaction.create({
      data: {
        walletId,
        type: "TRANSFER",
        asset: "XLM",
        amount: result.feeXlm.negated().toFixed(7),
        balanceAfter: xlmAfter.toFixed(7),
        memo: `send ${txHash} network fee`,
      },
    });
    return outcome;
  });
}

/** Tells the audit log and analytics about a send that went through, however late. */
async function reportSent(userId: string, transfer: WalletTransfer): Promise<void> {
  const { asset, amount, destination, txHash } = transfer;
  await audit({
    actorId: userId,
    action: "wallet.send",
    target: transfer.walletId,
    metadata: { asset, amount: amount.toFixed(7), destination, txHash },
  });
  // Custodial wallets belong to payers only.
  captureUserEvent(
    "wallet_sent",
    { id: userId, role: "PAYER" },
    { asset, amount: amount.toNumber(), stellar_tx_hash: txHash },
  );
}

/** What to tell the payer when the network took the send and it failed there. */
function failureMessage(code: string | null, asset: SendAsset): string {
  const fee = "Only the small network fee was charged.";
  switch (code) {
    case "op_no_destination":
    case "op_already_exists":
      return `The address changed while you were sending, so nothing was sent. ${fee} Review the send again.`;
    case "op_no_trust":
    case "op_line_full":
    case "op_not_authorized":
      return `That address could not receive ${asset}, so nothing was sent. ${fee}`;
    case "op_underfunded":
    case "op_low_reserve":
      return `Your wallet did not have enough it could spend, so nothing was sent. ${fee}`;
    default:
      return `The send did not go through, so nothing was sent. ${fee}`;
  }
}

const NOT_SENT = "The send did not go through, and nothing was taken from your wallet. Try again.";

function unconfirmed(txHash: string): AppError {
  return refused(
    "unconfirmed",
    "We could not confirm your send yet. The amount is on hold while we check it. Do not send it again. It will show under your sends.",
    { txHash },
  );
}

/** Answers a request that was made before from what became of it, sending nothing. */
function answerAgain(transfer: WalletTransfer, input: SendInput): SendOutcome {
  const same =
    transfer.asset === input.asset &&
    input.amount.equals(transfer.amount.toString()) &&
    transfer.destination === input.destination &&
    transfer.memoType === (input.memo?.type ?? null) &&
    transfer.memo === (input.memo?.value ?? null);
  if (!same) {
    throw refused(
      "request_reused",
      "The details changed after you reviewed them. Review it again.",
    );
  }
  const { txHash } = transfer;
  switch (transfer.outcome as TransferEnd | null) {
    case null:
      throw unconfirmed(txHash);
    case "sent":
      return { txHash, asset: input.asset, amount: input.amount, destination: input.destination };
    case "failed":
      throw refused("failed", failureMessage(null, input.asset), { txHash });
    case "expired":
      throw refused("failed", NOT_SENT, { txHash });
  }
}

/**
 * Sends what the payer confirmed. `requestId` names that one confirmation: asked
 * again with it, however often and however close together, this answers from the
 * first and sends nothing. Throws a 409 with a `reason` when the send is refused
 * or fails; nothing was sent then, except that `unconfirmed` and `in_progress`
 * cannot tell yet.
 */
export async function executeSend(input: ConfirmedSend): Promise<SendOutcome> {
  assertAvailable(input.asset);
  const wallet = await walletOf(input.userId);
  // A repeat must not be refused over a lost connection while the first is still
  // getting ready: the payer would be told nothing was sent, and send again.
  return oneAtATime(
    `${wallet.id}:${input.requestId}`,
    "send",
    () => refused("in_progress", "We are still working on this send. Check again in a moment."),
    () => sendOnce(wallet, input),
  );
}

async function sendOnce(wallet: CustodialWallet, input: ConfirmedSend): Promise<SendOutcome> {
  const { userId, requestId, asset, amount, destination, memo } = input;
  const earlier = () =>
    db.walletTransfer.findUnique({
      where: { walletId_requestId: { walletId: wallet.id, requestId } },
    });
  const before = await earlier();
  if (before) return answerAgain(before, input);

  // The hold stays: the wallet must not spend what the send may have spent.
  const lostTrack = (err: unknown, txHash: string) => {
    captureException(err, { source: "send", walletId: wallet.id, txHash });
    return unconfirmed(txHash);
  };

  // Set once the send is on hold and written down, just before it is sent. From
  // then on resolveUnconfirmedTransfers can finish it by its hash.
  const written: { transfer: WalletTransfer | null } = { transfer: null };
  let result: TransferResult;
  try {
    const plan = await planFrom(wallet, input);
    result = await walletService.transfer({
      encryptedSecret: wallet.encryptedSecret,
      destination,
      createAccount: plan.opensAccount,
      asset,
      amount,
      memo,
      feeXlm: plan.feeXlm,
      beforeSend: async (txHash) => {
        written.transfer = await hold(wallet.id, requestId, txHash, plan);
      },
    });
  } catch (err) {
    if (err instanceof TxOutcomeUnknownError) throw lostTrack(err, err.txHash);
    if (written.transfer) {
      // It never reached a ledger: nothing moved and no fee was charged.
      await closeTransfer(written.transfer, null);
    } else {
      // This call sent nothing, but the same request made twice at once may have:
      // its twin's hold is then what refused this one.
      const twin = await earlier();
      if (twin) return answerAgain(twin, input);
      if (err instanceof AppError) throw err;
    }
    console.error("[send] not submitted", { walletId: wallet.id, error: (err as Error).message });
    throw refused("failed", NOT_SENT);
  }

  const { txHash } = result;
  const transfer = written.transfer!;
  try {
    if ((await closeTransfer(transfer, result)) === "sent") await reportSent(userId, transfer);
  } catch (err) {
    throw lostTrack(err, txHash);
  }
  if (!result.ok) {
    throw refused("failed", failureMessage(result.failure, asset), {
      txHash,
      code: result.failure,
    });
  }
  return { txHash, asset, amount, destination };
}

// Cap Horizon lookups per run. What is left over is picked up by the next one.
const MAX_UNCONFIRMED_PER_RUN = 50;

/**
 * Ends the sends the request that made them did not: their outcome could not be
 * read, or could not be written down. Each is looked up by its hash again. One a
 * ledger took is recorded the way executeSend would have; one no ledger can take
 * any more has its holds freed; one Horizon cannot answer for waits for the next run.
 */
export async function resolveUnconfirmedTransfers(): Promise<{
  checked: number;
  resolved: number;
}> {
  const open = await db.walletTransfer.findMany({
    where: { resolvedAt: null },
    orderBy: { createdAt: "asc" },
    take: MAX_UNCONFIRMED_PER_RUN,
    include: { wallet: { select: { userId: true } } },
  });
  let resolved = 0;
  for (const { wallet, ...transfer } of open) {
    const { txHash, walletId } = transfer;
    try {
      const lookup = await walletService.transferOutcome(txHash, transfer.createdAt);
      if (lookup.state === "pending") continue;
      const outcome = await closeTransfer(
        transfer,
        lookup.state === "expired" ? null : lookup.result,
      );
      if (!outcome) continue;
      resolved++;
      if (outcome === "sent") await reportSent(wallet.userId, transfer);
      await audit({
        action: "wallet.send.unconfirmed.resolved",
        target: walletId,
        metadata: { txHash, outcome },
      });
    } catch (err) {
      captureException(err, { source: "send.unconfirmed.resolve", walletId, txHash });
    }
  }
  return { checked: open.length, resolved };
}

/** A send as the lists show it. */
export type PayerTransferListItem = {
  id: string;
  amount: string;
  destination: string;
  memo: string | null;
  /** Null while it is still being checked: no ledger may have it. */
  txUrl: string | null;
  createdAt: string;
};

/**
 * One page of the payer's sends, newest first: the ones that went through and the
 * ones still being checked. One that ended any other way moved nothing.
 */
export async function getPayerTransfers(
  userId: string,
  opts: { cursor?: string; limit: number },
): Promise<{ items: PayerTransferListItem[]; nextCursor?: string }> {
  const rows = await db.walletTransfer.findMany({
    where: { wallet: { userId }, OR: [{ outcome: "sent" }, { resolvedAt: null }] },
    orderBy: { createdAt: "desc" },
    take: opts.limit + 1,
    ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
  });
  const hasMore = rows.length > opts.limit;
  const page = hasMore ? rows.slice(0, opts.limit) : rows;
  const items = page.map((t) => ({
    id: t.id,
    amount: displayAsset(dec(t.amount.toString()), t.asset),
    destination: t.destination,
    memo: t.memo,
    txUrl: t.resolvedAt ? stellarTxUrl(t.txHash) : null,
    createdAt: t.createdAt.toISOString(),
  }));
  return { items, nextCursor: hasMore ? page[page.length - 1]!.id : undefined };
}
