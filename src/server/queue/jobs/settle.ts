// src/server/queue/jobs/settle.ts
import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { MerchantStatus, PaymentStatus } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { MERCHANT_TAKES_PAYMENTS } from "@/server/merchant/review";
import { fastSettleEnabled, rail } from "@/server/rails";
import { walletService } from "@/server/stellar/wallet";
import {
  escrowAppliesTo,
  escrowContractId,
  escrowTimeoutLedgers,
} from "@/server/stellar/escrow-config";
import {
  escrowCallMovedNothing,
  escrowFor,
  escrowJobId,
  EscrowContractError,
  EscrowNotSentError,
  EscrowTxFailedError,
  TX_TIMEOUT_SECONDS,
  type EscrowService,
} from "@/server/stellar/escrow";
import { dec, type Decimal } from "@/lib/money";
import { isIssuedAsset, type PaymentAsset } from "@/lib/assets";
import { badRequest, conflict } from "@/lib/errors";
import { withRetry } from "@/lib/retry";
import {
  isManualReviewFailureReason,
  MANUAL_REVIEW_FAILURE_PREFIX,
  PAYOUT_NOT_CHECKED_REASON,
  payoutFailedReason,
} from "@/lib/payment-status";
import { decryptSecret } from "@/server/crypto/envelope";
import { audit } from "@/server/auth/audit";
import { captureException } from "@/server/observability/error-tracking";
import { captureUserEvent } from "@/server/observability/analytics";
import { assetContract, railPayload } from "@/server/observability/payment-trail";
import { recordUnreadFee } from "@/server/wallet/unread-fees";
import { payoutRailFor, qrRail } from "@/server/rails/qr";
import {
  PaymongoAmbiguousError,
  PaymongoRequestError,
  PaymongoPreSendError,
  PaymongoResponseMismatchError,
} from "@/server/rails/paymongo";
import { XenditRequestError } from "@/server/rails/xendit";
import { PayoutNotFoundError, type PayoutResult, type PayoutStatus } from "@/server/rails/provider";
import * as queues from "@/server/queue/queues";
import type {
  ManualReviewPersistPayload,
  PaymentLockHandle,
  SettleJobData,
} from "@/server/queue/queues";
import {
  creditAsset,
  debitAsset,
  debitUnheld,
  lockWallet,
  releaseAsset,
} from "@/server/wallet/balances";
import {
  applyTransition,
  isStatusChanged,
  isTerminal,
  nextStep,
  TERMINAL,
  XLM_MOVED,
  type TxClient,
} from "@/server/payments/state-machine";

type PaymentWithRels = Awaited<ReturnType<typeof loadPayment>>;

function loadPayment(id: string) {
  return db.payment.findUniqueOrThrow({
    where: { id },
    include: { merchant: true, payer: { include: { wallet: true } } },
  });
}

/**
 * Envelope-encrypted secret of the HeyPay treasury account, used only to send a
 * payer's crypto back when their payment is refunded.
 */
/** How long to wait before re-checking a payout the rail still reports as pending. */
const PAYOUT_RECHECK_MS = Number(process.env.PAYOUT_RECHECK_MS ?? 30_000);
/**
 * Stop automatically re-submitting an ambiguous payout request before PayMongo's
 * ~24h idempotency window expires, so a blind retry can never pay twice.
 */
export const PAYOUT_AMBIGUOUS_RETRY_WINDOW_MS = 20 * 60 * 60_000;
/** Audit action marking a payment whose payout requires manual operator reconciliation. */
export const PAYOUT_MANUAL_REVIEW_ACTION = "payment.payout_manual_review_required";
/** Audit action of the admin's answer that ends such a hold. */
export const PAYOUT_MANUAL_REVIEW_RESOLVED_ACTION = "payment.payout_manual_review_resolved";
export { MANUAL_REVIEW_FAILURE_PREFIX, isManualReviewFailureReason };
/** Retry interval when a transient DB outage prevents persisting a manual-review hold. */
const MANUAL_REVIEW_PERSIST_RETRY_MS = 5_000;
/** Delay when another worker replica currently holds the distributed payment lock. */
const PAYMENT_LOCK_CONTENTION_RETRY_MS = 2_000;
/** How soon settlement goes on after a saved hold turns out to be answered. */
const ANSWERED_HOLD_RESUME_MS = 1_000;

export const NOT_MANUAL_REVIEW_FILTER = {
  OR: [
    { failureReason: null },
    { NOT: { failureReason: { startsWith: MANUAL_REVIEW_FAILURE_PREFIX } } },
  ],
};

/**
 * Reentrant per-payment execution mutex (prevents two concurrent jobs in the same
 * worker from interleaving `markSettled`/`releaseEscrow`/`escalatePayoutManualReview`
 * on the same payment, while allowing nested calls on the same async call stack).
 */
type ActiveDistributedLock = {
  handle: PaymentLockHandle | null;
  retainOnExit: boolean;
};

const heldLocalPaymentLocks = new AsyncLocalStorage<Set<string>>();
const heldDistributedPaymentLocks = new AsyncLocalStorage<Map<string, ActiveDistributedLock>>();
const localPaymentLockTails = new Map<string, Promise<void>>();

function optionalQueueHelper<K extends keyof typeof queues>(
  name: K,
): (typeof queues)[K] | undefined {
  try {
    return Object.hasOwn(queues, name) ? queues[name] : undefined;
  } catch {
    return undefined;
  }
}

async function readPendingManualReviewHold(
  paymentId: string,
): Promise<ManualReviewPersistPayload | null> {
  const local = pendingManualReviewHolds.get(paymentId);
  if (local) return local;
  const getter = optionalQueueHelper("getPendingManualReviewHold");
  if (typeof getter !== "function") return null;
  try {
    return await getter(paymentId);
  } catch {
    return null;
  }
}

/**
 * Stores the pending manual-review hold in local memory AND shared Redis
 * (retrying once on transient Redis errors). Returns `true` only when shared
 * Redis confirmed persistence (or when no Redis helper is mounted in unit tests).
 */
async function writePendingManualReviewHold(
  paymentId: string,
  payload: ManualReviewPersistPayload,
): Promise<boolean> {
  pendingManualReviewHolds.set(paymentId, payload);
  const setter = optionalQueueHelper("setPendingManualReviewHold");
  if (typeof setter !== "function") return true;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await setter(paymentId, payload);
      return true;
    } catch {
      // Retry once before reporting failure.
    }
  }
  return false;
}

async function clearPendingManualReviewHoldEverywhere(paymentId: string): Promise<void> {
  pendingManualReviewHolds.delete(paymentId);
  const clearer = optionalQueueHelper("clearPendingManualReviewHold");
  if (typeof clearer !== "function") return;
  try {
    await clearer(paymentId);
  } catch {
    // Postgres already holds the durable record; Redis key will expire via TTL.
  }
}

function setCurrentPaymentLockRetention(paymentId: string, retain: boolean): void {
  const entry = heldDistributedPaymentLocks.getStore()?.get(paymentId);
  if (entry) entry.retainOnExit = retain;
}

async function assertCurrentPaymentLockHeld(paymentId: string): Promise<boolean> {
  const entry = heldDistributedPaymentLocks.getStore()?.get(paymentId);
  if (!entry?.handle) return true;
  try {
    return await entry.handle.assertHeld();
  } catch {
    return false;
  }
}

/**
 * Acquires the distributed Redis payment lock reentrantly (never re-acquires
 * when already held on the current async call stack). **Fails closed** when
 * Redis rejects the lock command so no worker can proceed to PayMongo or
 * escrow release without holding a verified lock.
 */
async function withDistributedPaymentLock<T>(
  paymentId: string,
  fn: () => Promise<T>,
): Promise<{ acquired: true; value: T } | { acquired: false }> {
  const held = heldDistributedPaymentLocks.getStore();
  if (held?.has(paymentId)) {
    return { acquired: true, value: await fn() };
  }

  const acquireLock = optionalQueueHelper("acquirePaymentLock");
  let handle: PaymentLockHandle | null = null;
  if (typeof acquireLock === "function") {
    try {
      handle = await acquireLock(paymentId);
      if (!handle) return { acquired: false };
    } catch (err) {
      captureException(err, { source: "settle", paymentId, step: "acquire_payment_lock" });
      return { acquired: false };
    }
  }

  const nextHeld = new Map(held);
  const entry: ActiveDistributedLock = { handle, retainOnExit: false };
  nextHeld.set(paymentId, entry);
  try {
    const value = await heldDistributedPaymentLocks.run(nextHeld, fn);
    return { acquired: true, value };
  } finally {
    if (entry.handle) {
      if (entry.retainOnExit) {
        entry.handle.stopRenewalWithoutRelease();
      } else {
        await entry.handle.release();
      }
    }
  }
}

/**
 * Runs `fn` under both the local and distributed per-payment locks without
 * blocking if another worker replica currently owns the payment. Used by
 * `reconcile` so it never polls PayMongo or defers a hold while a settle job
 * is actively processing the same payment.
 */
export async function tryWithPaymentLock<T>(
  paymentId: string,
  fn: () => Promise<T>,
): Promise<{ acquired: true; value: T } | { acquired: false }> {
  return withLocalPaymentLock(paymentId, () => withDistributedPaymentLock(paymentId, fn));
}

export async function isPaymentUnderManualReview(paymentId: string): Promise<boolean> {
  return isUnderManualReview(db, paymentId);
}

async function withLocalPaymentLock<T>(paymentId: string, fn: () => Promise<T>): Promise<T> {
  const held = heldLocalPaymentLocks.getStore();
  if (held?.has(paymentId)) return fn();

  const prev = localPaymentLockTails.get(paymentId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => current);
  localPaymentLockTails.set(paymentId, tail);

  await prev;
  const nextHeld = new Set(held);
  nextHeld.add(paymentId);
  try {
    return await heldLocalPaymentLocks.run(nextHeld, fn);
  } finally {
    release();
    if (localPaymentLockTails.get(paymentId) === tail) {
      localPaymentLockTails.delete(paymentId);
    }
  }
}

/**
 * In-memory hold memory for a payment whose DB hold insert failed transiently.
 * Ensures that even a normal `{ paymentId }` job arriving on this worker before
 * the delayed `persistManualReview` retry fires will persist the hold instead of
 * polling the rail again.
 */
const pendingManualReviewHolds = new Map<string, ManualReviewPersistPayload>();

/** How long a fast-settled payout is followed before it is reported as stuck. */
const FAST_SETTLE_VERIFY_WINDOW_MS = 30 * 60_000;
/** Audit action recording how a fast-settled payout really ended at Xendit. */
const FAST_SETTLE_OUTCOME = "payment.fast_settle_outcome";

/**
 * An escrow refund that started but never saved its hash may be reclaimed after
 * this long. It is longer than the escrow's transaction lifetime (180s), so the
 * earlier attempt has either landed or expired by then.
 */
export const ESCROW_REFUND_RECLAIM_MS = 5 * 60_000;

/** Why a payment its payer took back from the escrow failed, as the payer reads it. */
export const ESCROW_EXPIRED_REASON = "Escrow deadline passed before the payment settled";
/** Marks, on the REFUND_PENDING event, a refund the payer made after the deadline. */
export const ESCROW_EXPIRED_DETAIL = "escrowExpired";
/** Audit action recording how the payout of such a payment really ended. */
const EXPIRED_PAYOUT_OUTCOME = "payment.expired_payout_outcome";
/** Why a payment cancelled at the escrow deadline failed, as the payer reads it. */
export const PAYMENT_CANCELLED_REASON =
  "The merchant was not paid within the time limit, so this payment was cancelled";
/**
 * Marks, on the REFUND_PENDING event, a payment cancelled at the escrow deadline:
 * its crypto stays in the escrow until the payer takes it back themselves.
 */
export const AWAITS_PAYER_REFUND_DETAIL = "awaitsPayerRefund";

/**
 * How long after its quote ended a payer-signed deposit is still looked for. The
 * deposit is valid until the quote ends at the latest, and the ledger that takes
 * it in closes a few seconds after it was sent.
 */
const PAYER_DEPOSIT_GRACE_MS = 30_000;
/** How soon to look again for a payer-signed deposit that has not landed yet. */
const PAYER_DEPOSIT_RECHECK_MS = 5_000;
/** Why a payment failed when its deposit never reached the chain. */
const DEPOSIT_NOT_CONFIRMED = "stellar tx failed to confirm";

/** The payment's escrow job id as the contract's `BytesN<32>`. */
function escrowJob(p: { escrowJobId: string | null }): Buffer {
  return Buffer.from(p.escrowJobId!, "hex");
}

function treasurySecret(): string {
  const value = process.env.HEYPAY_TREASURY_SECRET_ENC?.trim();
  if (!value) throw new Error("HEYPAY_TREASURY_SECRET_ENC is not set; refunds cannot be sent");
  return value;
}

/**
 * What a payment costs the payer, split by balance. The crypto leg is denominated
 * in `payment.asset`; the Stellar fee is always XLM. When the asset *is* XLM the
 * two collapse into one balance, and `xlmFee` is folded into `assetAmount` so the
 * ledger keeps writing a single combined entry, exactly as it did pre-multi-asset.
 */
type PaymentLegs = { asset: PaymentAsset; assetAmount: Decimal; xlmFee: Decimal | null };

function legs(p: {
  asset: PaymentAsset;
  amountAsset: { toString(): string };
  networkFeeXlm: { toString(): string };
}): PaymentLegs {
  const amountAsset = dec(p.amountAsset.toString());
  const networkFeeXlm = dec(p.networkFeeXlm.toString());
  if (isIssuedAsset(p.asset)) {
    return { asset: p.asset, assetAmount: amountAsset, xlmFee: networkFeeXlm };
  }
  return { asset: p.asset, assetAmount: amountAsset.plus(networkFeeXlm), xlmFee: null };
}

/**
 * What the escrow holds for a payment, and so what a refund returns. A deposit
 * the payer signed with their own wallet is the quoted amount alone: their
 * wallet paid the network's fees itself.
 */
function heldAmount(p: Parameters<typeof legs>[0] & { externalPublicKey: string | null }): Decimal {
  return p.externalPublicKey ? dec(p.amountAsset.toString()) : legs(p).assetAmount;
}

export async function processSettleJob(job: { data: SettleJobData }): Promise<void> {
  const { paymentId, persistManualReview } = job.data;
  return withLocalPaymentLock(paymentId, async () => {
    const lockResult = await withDistributedPaymentLock(paymentId, async () => {
      // Check pending manual-review holds (job payload, local memory, OR shared
      // Redis key) BEFORE calling `loadPayment`. That guarantees:
      // 1) A >35s Postgres outage never fails `loadPayment` and exhausts BullMQ's
      //    5 attempts before `escalatePayoutManualReview` can reschedule.
      // 2) Another worker replica receiving an ordinary `{ paymentId }` job after
      //    a failed DB hold write immediately sees the shared Redis hold and
      //    persists it instead of polling PayMongo or settling.
      const pendingHold = persistManualReview ?? (await readPendingManualReviewHold(paymentId));
      if (pendingHold) {
        await escalatePayoutManualReview(
          { id: paymentId, reference: pendingHold.reference },
          pendingHold.reason,
          pendingHold.metadata,
          pendingHold.decidedAt ?? new Date(0).toISOString(),
        );
        return;
      }

      const payment = await loadPayment(paymentId);
      if (isTerminal(payment.status)) {
        await clearPendingManualReviewHoldEverywhere(payment.id);
        // A fast-settled payment is final already; only Xendit's own answer is still owed.
        if (payment.status === PaymentStatus.SETTLED) {
          // For a worker that died after settling the payment, before queueing its email.
          if (!payment.merchantEmailedAt) await queueMerchantPaidEmail(payment);
          await verifyFastSettle(payment);
        }
        if (payment.status === PaymentStatus.REFUNDED) await verifyExpiredPayout(payment);
        return;
      }

      // Hold payments already escalated to manual review across queued retries and
      // late webhooks so automatic settlement/refund cannot run before an operator acts.
      if (
        isManualReviewFailureReason(payment.failureReason) ||
        (await isUnderManualReview(db, payment.id))
      ) {
        return;
      }

      try {
        await dispatch(payment);
      } catch (err) {
        // Another job, or a request, moved the payment while this step worked from the
        // status it read. That move stands and this step changed nothing, so the
        // payment is neither failed nor refunded for it: it is picked up again at the
        // status it is in now.
        if (isStatusChanged(err)) {
          if (!(await isUnderManualReview(db, payment.id))) {
            await queues.enqueueSettle(payment.id);
          }
          return;
        }
        await handleFailure(payment, err);
        return; // terminal/refund path handled; do not rethrow
      }

      const fresh = await db.payment.findUniqueOrThrow({
        where: { id: payment.id },
        select: { status: true, failureReason: true },
      });
      // Only chain the next step when this one advanced and no manual-review hold is active.
      if (
        fresh.status !== payment.status &&
        !isTerminal(fresh.status) &&
        !isManualReviewFailureReason(fresh.failureReason) &&
        !(await isUnderManualReview(db, payment.id)) &&
        nextStep(fresh.status)
      ) {
        await queues.enqueueSettle(payment.id);
      }
    });

    if (!lockResult.acquired) {
      // Another worker replica currently holds the distributed payment lock;
      // reschedule without touching Postgres or bypassing the lock.
      await safeEnqueueSettle(
        paymentId,
        PAYMENT_LOCK_CONTENTION_RETRY_MS,
        persistManualReview ? { persistManualReview } : {},
      );
    }
  });
}

async function dispatch(p: PaymentWithRels): Promise<void> {
  switch (p.status) {
    case PaymentStatus.AUTHORIZED:
      return stepSubmitStellar(p);
    case PaymentStatus.STELLAR_SUBMITTED:
      return stepConfirmStellar(p);
    case PaymentStatus.STELLAR_CONFIRMED:
      return stepRequestPayout(p);
    case PaymentStatus.PAYOUT_SUBMITTED:
      return stepCheckPayout(p);
    case PaymentStatus.REFUND_PENDING:
      return stepRefund(p);
    default:
      return; // CREATED/QUOTED are driven synchronously by quote/confirm
  }
}

// AUTHORIZED → STELLAR_SUBMITTED (payer's crypto → HeyPay treasury)
async function stepSubmitStellar(p: PaymentWithRels): Promise<void> {
  // The payer signed the deposit with their own wallet. HeyPay holds no key to
  // that account, so there is nothing for it to sign or send here.
  if (p.externalPublicKey) return stepPayerDeposited(p);
  // ESCROW_ENABLED only decides for new payments. Later steps follow `escrowJobId`,
  // so turning it off never strands a payment already in the escrow.
  // Likewise a payment already sent to the treasury, which has a hash but no job.
  if (p.escrowJobId || (!p.stellarTxHash && escrowAppliesTo(p.asset))) {
    return stepDepositEscrow(p);
  }
  const wallet = p.payer.wallet!;
  const { asset, assetAmount } = legs(p);
  // Idempotency: if a tx was already submitted, just advance.
  let txHash = p.stellarTxHash;
  if (!txHash) {
    const deposit = await withRetry(() => rail.getDepositAddress(asset), {
      label: "getDepositAddress",
    });
    // The payment reference is the memo, so every treasury deposit traces back
    // to its payment.
    const memo = deposit.memo ?? p.reference;
    // No withRetry: a send that was only slow to answer would be made twice.
    const res = await walletService.sendAsset({
      encryptedSecret: wallet.encryptedSecret,
      destination: deposit.address,
      asset,
      amount: assetAmount,
      memo,
    });
    txHash = res.txHash;
    await db.payment.update({ where: { id: p.id }, data: { stellarTxHash: txHash } });
    captureUserEvent(
      "payment_crypto_sent",
      { id: p.payerId, role: "PAYER" },
      {
        payment_id: p.id,
        reference: p.reference,
        merchant_id: p.merchantId,
        asset,
        ...assetContract(asset),
        amount_asset: assetAmount.toFixed(7),
        payer_wallet_address: wallet.stellarPublicKey,
        destination_address: deposit.address,
        memo,
        stellar_tx_hash: txHash,
      },
    );
  }
  await applyTransition(db, p, PaymentStatus.STELLAR_SUBMITTED, { stellarTxHash: txHash });
}

// AUTHORIZED → STELLAR_SUBMITTED (payer's crypto → Soroban escrow, held under the payment's job id)
async function stepDepositEscrow(p: PaymentWithRels): Promise<void> {
  const wallet = p.payer.wallet!;
  const { asset, assetAmount } = legs(p);
  // Each escrow instance holds one token, so the asset picks the contract.
  const escrow = escrowFor(asset);
  const jobId = escrowJobId(p.id);
  const mark = jobId.toString("hex");
  let txHash = p.stellarTxHash;
  // Marked with a job, an earlier run may have sent the deposit and stopped there.
  // It is not sent again: the confirm step asks whether it landed.
  if (!p.escrowJobId) {
    await syncEscrowTimeout(escrow);
    // The mark says a deposit may be out there. It goes in before anything is
    // sent, only one run can put it in, and that run alone takes it back, when
    // nothing can have moved.
    const authorized = { id: p.id, status: PaymentStatus.AUTHORIZED };
    const claimed = await db.payment.updateMany({
      where: { ...authorized, stellarTxHash: null, escrowJobId: null },
      data: { escrowJobId: mark },
    });
    const unmark = () =>
      db.payment.updateMany({
        where: { ...authorized, escrowJobId: mark },
        data: { escrowJobId: null, stellarTxHash: null },
      });
    const lockHeld = claimed.count === 1 && (await assertCurrentPaymentLockHeld(p.id));
    if (!lockHeld) {
      // Another run has the payment, or may have taken it over: this one sends nothing.
      if (claimed.count === 1) await unmark();
      await queues.enqueueSettle(p.id, { delayMs: PAYOUT_RECHECK_MS });
      return;
    }
    // No withRetry: its timeout is shorter than the deposit's confirmation wait,
    // and a retry racing a deposit still in flight gains nothing.
    try {
      const res = await escrow.deposit({
        jobId,
        encryptedSecret: wallet.encryptedSecret,
        amount: assetAmount,
        // Saved before it is sent: a run that stops right after sending still
        // leaves the hash the deposit and its fee are looked up by.
        beforeSend: async (hash) => {
          const saved = await db.payment.updateMany({
            where: { ...authorized, stellarTxHash: null, escrowJobId: mark },
            data: { stellarTxHash: hash },
          });
          if (saved.count === 0) throw new Error(`Another run took over ${p.reference}`);
        },
      });
      txHash = res.txHash;
    } catch (err) {
      if (err instanceof EscrowTxFailedError && err.status !== "FAILED") {
        // Sent but not seen landing in time; the confirm step decides from the hash.
        txHash = err.txHash;
      } else if (!(err instanceof EscrowContractError && err.code === "JobExists")) {
        // Refused before it was sent, or failed in a ledger: nothing moved. A ledger
        // takes its fee for a failed one too.
        if (err instanceof EscrowTxFailedError) {
          await recordUnreadFee(db, {
            walletId: wallet.id,
            paymentId: p.id,
            txHash: err.txHash,
            booked: null,
            memo: escrowFeeMemo(p),
          });
        }
        await unmark();
        throw err;
      }
      // JobExists: the escrow has a deposit for this payment already, and the
      // confirm step finds it there.
    }
    captureUserEvent(
      "payment_crypto_sent",
      { id: p.payerId, role: "PAYER" },
      {
        payment_id: p.id,
        reference: p.reference,
        merchant_id: p.merchantId,
        asset,
        ...assetContract(asset),
        amount_asset: assetAmount.toFixed(7),
        payer_wallet_address: wallet.stellarPublicKey,
        destination_address: escrowContractId(asset) ?? undefined,
        escrow_job_id: jobId.toString("hex"),
        stellar_tx_hash: txHash,
      },
    );
  }
  // The mark has to be there still: the run that made it may have just taken it
  // back, and then there is no deposit to confirm.
  await applyTransition(
    db,
    p,
    PaymentStatus.STELLAR_SUBMITTED,
    { stellarTxHash: txHash, escrowJobId: mark },
    { extraWhere: { escrowJobId: mark } },
  );
}

// AUTHORIZED → STELLAR_SUBMITTED for a deposit the payer signed themselves. It
// was recorded and handed to the network when it was accepted
// (payments/signed.ts), so this only moves the payment on.
async function stepPayerDeposited(p: PaymentWithRels): Promise<void> {
  if (!p.stellarTxHash || !p.escrowJobId) {
    throw new Error(`Payer-signed payment ${p.reference} has no deposit recorded`);
  }
  await applyTransition(db, p, PaymentStatus.STELLAR_SUBMITTED, {
    stellarTxHash: p.stellarTxHash,
    escrowJobId: p.escrowJobId,
    externalPublicKey: p.externalPublicKey,
  });
}

/**
 * Keeps the contract's payer self-refund window at ESCROW_TIMEOUT_LEDGERS. The
 * contract reads the window when a deposit happens, so it is checked before
 * each one, on the instance about to take it; jobs already held keep the
 * deadline they were given.
 */
export async function syncEscrowTimeout(escrow: EscrowService): Promise<void> {
  const wanted = escrowTimeoutLedgers();
  if (wanted === null || (await escrow.getTimeout()) === wanted) return;
  try {
    await escrow.setTimeout(wanted);
  } catch (err) {
    // Another deposit may have set it at the same moment, taking the treasury's
    // sequence number; that is fine as long as the window is now the wanted one.
    if ((await escrow.getTimeout()) !== wanted) throw err;
  }
}

// STELLAR_SUBMITTED → STELLAR_CONFIRMED (debit + release reservation) | FAILED (tx never landed)
async function stepConfirmStellar(p: PaymentWithRels): Promise<void> {
  if (p.externalPublicKey) return stepConfirmPayerDeposit(p);
  const wallet = p.payer.wallet!;
  const { asset, assetAmount, xlmFee } = legs(p);
  const ok = p.escrowJobId
    ? await custodialDepositLanded(p, wallet.stellarPublicKey)
    : await withRetry(() => walletService.confirmTx(p.stellarTxHash!), { label: "confirmTx" });
  if (ok === null) {
    // Not knowing never fails a payment.
    await queues.enqueueSettle(p.id, { delayMs: PAYOUT_RECHECK_MS });
    return;
  }
  // A contract call pays a Soroban resource fee that `networkFeeXlm` (the classic
  // base fee) does not cover. Read what the deposit really charged, so the
  // payer's balance matches the chain. Skipped on a rerun that already debited.
  const debited =
    ok &&
    (await db.walletTransaction.findFirst({ where: { paymentId: p.id, type: "PAYMENT_DEBIT" } }));
  const sorobanFee = ok && p.escrowJobId && !debited ? await escrowFeeCharged(p) : null;
  // The deposit is one transaction, so what it charged already includes the base
  // fee. An issued asset's base fee is debited from XLM on its own below; only
  // the rest is added here, and the two entries add up to what the chain took.
  const escrowFee = sorobanFee && xlmFee ? sorobanFee.minus(xlmFee) : sorobanFee;

  if (!ok) {
    // Tx definitively failed → crypto never moved → release reservations, FAILED (no refund needed).
    await db.$transaction(async (tx) => {
      await releaseReservations(tx, wallet.id, p);
      await applyTransition(tx, p, PaymentStatus.FAILED, {
        failureReason: "stellar tx failed to confirm",
      });
      await tx.payment.update({
        where: { id: p.id },
        data: { failureReason: "stellar tx failed to confirm" },
      });
    });
    return;
  }

  await db.$transaction(async (tx) => {
    // Idempotency: skip if a debit already exists for this payment.
    const existing = await tx.walletTransaction.findFirst({
      where: { paymentId: p.id, type: "PAYMENT_DEBIT" },
    });
    if (!existing) {
      const balanceAfter = await debitAsset(tx, wallet.id, asset, assetAmount);
      await tx.walletTransaction.create({
        data: {
          walletId: wallet.id,
          type: "PAYMENT_DEBIT",
          asset,
          amount: assetAmount.negated().toFixed(7),
          balanceAfter: balanceAfter.toFixed(7),
          stellarTxHash: p.stellarTxHash,
          paymentId: p.id,
          memo: p.reference,
        },
      });
      if (xlmFee) {
        // The Stellar fee for an issued-asset payment leaves the XLM balance, not
        // the asset one. It shares the payment's tx hash, which is unique on
        // WalletTransaction, so this entry carries none.
        const xlmAfter = await debitAsset(tx, wallet.id, "XLM", xlmFee);
        await tx.walletTransaction.create({
          data: {
            walletId: wallet.id,
            type: "PAYMENT_DEBIT",
            asset: "XLM",
            amount: xlmFee.negated().toFixed(7),
            balanceAfter: xlmAfter.toFixed(7),
            paymentId: p.id,
            memo: `${p.reference} network fee`,
          },
        });
      }
      if (escrowFee?.greaterThan(0)) {
        // Shares the deposit's tx hash like the fee entry above, so it carries none.
        const xlmAfter = await debitUnheld(tx, wallet.id, "XLM", escrowFee);
        await tx.walletTransaction.create({
          data: {
            walletId: wallet.id,
            type: "PAYMENT_DEBIT",
            asset: "XLM",
            amount: escrowFee.negated().toFixed(7),
            balanceAfter: xlmAfter.toFixed(7),
            paymentId: p.id,
            memo: escrowFeeMemo(p),
          },
        });
      }
      if (p.escrowJobId && p.stellarTxHash && !sorobanFee) {
        await recordUnreadFee(tx, {
          walletId: wallet.id,
          paymentId: p.id,
          txHash: p.stellarTxHash,
          booked: xlmFee,
          memo: escrowFeeMemo(p),
        });
      }
    }
    await applyTransition(tx, p, PaymentStatus.STELLAR_CONFIRMED, {
      asset,
      debitedAsset: assetAmount.toFixed(7),
      debitedXlmFee: xlmFee?.toFixed(7),
      debitedEscrowFeeXlm: escrowFee?.toFixed(7),
    });
  });
}

/**
 * Whether the escrow took a deposit HeyPay sent. Horizon confirms it by its hash,
 * but it can be down or behind the network after the crypto has moved, and a
 * deposit whose hash was lost has none, so the contract has the last word. Null
 * while that is not known: the contract cannot be read, or its ledger is not yet
 * past the time the deposit was valid until.
 */
async function custodialDepositLanded(p: PaymentWithRels, from: string): Promise<boolean | null> {
  try {
    if (
      p.stellarTxHash &&
      (await withRetry(() => walletService.confirmTx(p.stellarTxHash!), { label: "confirmTx" }))
    ) {
      return true;
    }
  } catch (err) {
    captureDepositError(p, err, "confirm_tx");
  }
  try {
    // The payment moved to STELLAR_SUBMITTED after the deposit was signed.
    const validUntil = p.updatedAt.getTime() + TX_TIMEOUT_SECONDS * 1000;
    const { job, final } = await readDeposit(p, validUntil);
    if (job) return job.from === from;
    return final ? false : null;
  } catch (err) {
    captureDepositError(p, err, "custodial_deposit");
    return null;
  }
}

/**
 * The payment's job in the escrow. `final` says that a missing job will stay
 * missing: the chain is past `validUntil`, so no ledger can still take the
 * deposit. The job must then be read from that ledger or a later one, because an
 * RPC server that is behind would answer that there is no job when there is.
 */
async function readDeposit(p: PaymentWithRels, validUntil: number) {
  const escrow = escrowFor(p.asset);
  const { sequence, closedAt } = await escrow.getLastClosedLedger();
  return {
    job: await escrow.getJob(escrowJob(p), { asOf: sequence }),
    final: closedAt.getTime() > validUntil,
  };
}

function captureDepositError(p: PaymentWithRels, err: unknown, step: string): void {
  captureException(err, { source: "settle", paymentId: p.id, reference: p.reference, step });
}

// STELLAR_SUBMITTED → STELLAR_CONFIRMED | FAILED for a deposit the payer signed
// with their own wallet. No HeyPay balance paid it, so none is debited, and no
// hold was taken that a failure would have to release: what the payer holds is
// the chain's to say.
//
// The proof is the contract itself: it holds the payment's job, from the
// payer's account, for the payment's amount, or it does not. The deposit's hash
// alone is not asked, because a payer could put a smaller deposit under the same
// job id themselves; the signed one would then fail, and only the amount held
// tells the two apart. The payer has the signed transaction and can send it for
// as long as it is valid, so the payment is not failed while it still could land.
async function stepConfirmPayerDeposit(p: PaymentWithRels): Promise<void> {
  const held = await payerDepositHeld(p);
  if (held === null) {
    // The contract cannot be read; not knowing never fails a payment.
    await queues.enqueueSettle(p.id, { delayMs: PAYOUT_RECHECK_MS });
    return;
  }
  if (held === "not_yet") {
    await queues.enqueueSettle(p.id, { delayMs: PAYER_DEPOSIT_RECHECK_MS });
    return;
  }
  if (held) {
    await applyTransition(db, p, PaymentStatus.STELLAR_CONFIRMED, {
      asset: p.asset,
      externalPublicKey: p.externalPublicKey,
      depositedAsset: heldAmount(p).toFixed(7),
    });
    return;
  }

  // The deposit never landed and no longer can: the payment's crypto never left
  // the payer's wallet, so there is nothing to refund.
  await db.$transaction(async (tx) => {
    await applyTransition(tx, p, PaymentStatus.FAILED, { failureReason: DEPOSIT_NOT_CONFIRMED });
    await tx.payment.update({
      where: { id: p.id },
      data: { failureReason: DEPOSIT_NOT_CONFIRMED },
    });
  });
}

/**
 * Whether the escrow has this payment's deposit: its job, from the payer's own
 * account, for the payment's amount. A job stays readable after it is released
 * or refunded, so a deposit that landed is still found. "not_yet" while it could
 * still land, and null when the contract cannot be read.
 */
async function payerDepositHeld(p: PaymentWithRels): Promise<boolean | "not_yet" | null> {
  try {
    const validUntil = (p.quoteExpiresAt?.getTime() ?? 0) + PAYER_DEPOSIT_GRACE_MS;
    const { job, final } = await readDeposit(p, validUntil);
    if (job && job.from === p.externalPublicKey && job.amount.equals(heldAmount(p))) return true;
    return final ? false : "not_yet";
  } catch (err) {
    captureException(err, {
      source: "settle",
      paymentId: p.id,
      reference: p.reference,
      step: "payer_deposit",
    });
    return null;
  }
}

/**
 * Whether a failed `submitPayout` call is known for certain to have never moved
 * fiat (so automatically refunding the payer's crypto is safe). Network errors,
 * timeouts, 5xx, 409 conflicts, 429s, and malformed 2xx responses are ambiguous:
 * the rail may have accepted the payout, so we must NOT auto-refund.
 */
function isDefinitivePayoutRejection(err: unknown): boolean {
  if (err instanceof PaymongoRequestError) {
    return err.status >= 400 && err.status < 500 && err.status !== 409 && err.status !== 429;
  }
  if (err instanceof XenditRequestError) {
    return err.status >= 400 && err.status < 500 && err.status !== 409 && err.status !== 429;
  }
  if (err instanceof Error && "definitivePreSend" in err && err.definitivePreSend === true) {
    return true;
  }
  return false;
}

class PreSendPayoutError extends Error {
  readonly definitivePreSend = true;
  constructor(message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "PreSendPayoutError";
  }
}

/**
 * Thrown ONLY when the rail explicitly reports a payout as terminal FAILED.
 * Only this error may transition a PAYOUT_SUBMITTED payment to REFUND_PENDING.
 */
class PayoutTerminalFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PayoutTerminalFailedError";
  }
}

/**
 * Thrown ONLY on a fresh first payout attempt (no prior claim/ambiguity) when
 * the request failed definitively before moving fiat.
 */
class DefinitiveFirstAttemptRejectionError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "DefinitiveFirstAttemptRejectionError";
  }
}

/**
 * Thrown when `releaseEscrow` discovers the escrow job was ALREADY refunded
 * on-chain by the payer after the deadline. `handleFailure` allows this to
 * close the payment cleanly as REFUNDED (no new on-chain refund is sent).
 */
class EscrowAlreadyRefundedOnChainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EscrowAlreadyRefundedOnChainError";
  }
}

/**
 * Errors that cannot be resolved by blind automatic retries (contradictory
 * transfer identity/amount, or truncated/no-cursor lookup) and must escalate
 * immediately to manual operator review instead of retrying for 20 hours.
 */
/**
 * Fixed safe reason code for manual-review audit/error records (never echoes
 * raw provider response values into audit metadata or exception text).
 */
export function manualReviewReasonCode(err: unknown): string {
  if (err instanceof PaymongoResponseMismatchError) return "payout_response_mismatch";
  if (err instanceof PayoutNotFoundError) return "payout_not_found_after_deadline";
  if (err instanceof PaymongoAmbiguousError) return "payout_lookup_inconclusive";
  return "payout_manual_review";
}

async function safeAudit(input: Parameters<typeof audit>[0]): Promise<void> {
  try {
    await audit(input);
  } catch (err) {
    captureException(err, { source: "settle", step: "audit_fallback", action: input.action });
  }
}

async function safeEnqueueSettle(
  paymentId: string,
  delayMs: number,
  opts: { persistManualReview?: ManualReviewPersistPayload } = {},
): Promise<void> {
  try {
    await queues.enqueueSettle(paymentId, {
      delayMs,
      ...(opts.persistManualReview ? { persistManualReview: opts.persistManualReview } : {}),
    });
  } catch (err) {
    captureException(err, { source: "settle", paymentId, step: "enqueue_fallback" });
  }
}

function requiresImmediateManualReview(err: unknown): boolean {
  if (err instanceof PaymongoResponseMismatchError || err instanceof PayoutNotFoundError) {
    return true;
  }
  if (
    err instanceof PaymongoAmbiguousError &&
    /longer than|no cursor|inconclusive/i.test(err.message)
  ) {
    return true;
  }
  return false;
}

/** Whether the audit log's last word on the payment is a hold, not an admin's answer to one. */
async function hasOpenReview(
  client: { auditLog: Pick<typeof db.auditLog, "findFirst"> },
  paymentId: string,
): Promise<boolean> {
  const last = await client.auditLog.findFirst({
    where: {
      action: { in: [PAYOUT_MANUAL_REVIEW_ACTION, PAYOUT_MANUAL_REVIEW_RESOLVED_ACTION] },
      target: paymentId,
    },
    orderBy: { createdAt: "desc" },
    select: { action: true },
  });
  return last !== null && last.action !== PAYOUT_MANUAL_REVIEW_RESOLVED_ACTION;
}

/** Whether an admin has answered a hold on the payment since `savedAt`. */
async function answeredSince(paymentId: string, savedAt: string): Promise<boolean> {
  const answer = await db.auditLog.findFirst({
    where: {
      action: PAYOUT_MANUAL_REVIEW_RESOLVED_ACTION,
      target: paymentId,
      createdAt: { gte: savedAt },
    },
    select: { id: true },
  });
  return answer !== null;
}

async function isUnderManualReview(
  client: {
    auditLog: Pick<typeof db.auditLog, "findFirst">;
    payment?: Partial<Pick<typeof db.payment, "findUnique">>;
  },
  paymentId: string,
): Promise<boolean> {
  if ((await readPendingManualReviewHold(paymentId)) !== null) return true;
  if (await hasOpenReview(client, paymentId)) return true;
  if (typeof client.payment?.findUnique === "function") {
    const paymentRow = await client.payment.findUnique({
      where: { id: paymentId },
      select: { failureReason: true },
    });
    if (isManualReviewFailureReason(paymentRow?.failureReason)) return true;
  }
  return false;
}

/**
 * Durably persists a manual-review hold atomically across BOTH `Payment.failureReason`
 * (`manual_review:<reason>`) and `AuditLog` (`PAYOUT_MANUAL_REVIEW_ACTION`) inside a
 * single transaction while holding the per-payment distributed lock. If persistence
 * fails transiently, writes the pending hold to shared Redis BEFORE releasing the
 * lock and schedules a dedicated `persistManualReview` retry job so no worker can
 * poll the rail or settle before the hold is committed in Postgres.
 *
 * `savedAt` is given when an earlier hold is written again after such a failure. An
 * admin may have answered it since, and then it is dropped and settlement goes on.
 */
export async function escalatePayoutManualReview(
  p: { id: string; reference: string },
  reason: string,
  metadata: Record<string, string | number | boolean | null | undefined> = {},
  savedAt?: string,
): Promise<boolean> {
  return withLocalPaymentLock(p.id, async () => {
    const payload: ManualReviewPersistPayload = {
      reference: p.reference,
      reason,
      metadata,
      decidedAt: savedAt ?? new Date().toISOString(),
    };
    const lockResult = await withDistributedPaymentLock(p.id, async () => {
      const holdReason = `${MANUAL_REVIEW_FAILURE_PREFIX}${reason}`;
      let persistedNewAudit = false;
      try {
        if (savedAt && (await answeredSince(p.id, savedAt))) {
          // This worker's own copy may be the answered one, and hide a newer hold in Redis.
          if (pendingManualReviewHolds.get(p.id)?.decidedAt === savedAt) {
            pendingManualReviewHolds.delete(p.id);
          }
          const newer = await readPendingManualReviewHold(p.id);
          if (newer?.decidedAt && !(await answeredSince(p.id, newer.decidedAt))) {
            return escalatePayoutManualReview(p, newer.reason, newer.metadata, newer.decidedAt);
          }
          await clearPendingManualReviewHoldEverywhere(p.id);
          await safeEnqueueSettle(p.id, ANSWERED_HOLD_RESUME_MS);
          return true;
        }
        const persist = async (tx: {
          auditLog: Pick<typeof db.auditLog, "findFirst" | "create">;
          payment?: Partial<Pick<typeof db.payment, "updateMany">>;
        }) => {
          if (typeof tx.payment?.updateMany === "function") {
            await tx.payment.updateMany({
              where: { id: p.id, status: { notIn: Array.from(TERMINAL) } },
              data: { failureReason: holdReason },
            });
          }
          if (!(await hasOpenReview(tx, p.id))) {
            await tx.auditLog.create({
              data: {
                actorId: null,
                action: PAYOUT_MANUAL_REVIEW_ACTION,
                target: p.id,
                metadata: { reference: p.reference, reason, ...metadata },
              },
            });
            persistedNewAudit = true;
          }
        };

        if (typeof db.$transaction === "function") {
          await db.$transaction(async (tx) => persist(tx));
        } else {
          await persist(db);
        }
        await clearPendingManualReviewHoldEverywhere(p.id);
      } catch (err) {
        // Immediately record local hold, mark lock for fail-safe retention, and
        // alert operators BEFORE awaiting any Redis I/O so a disconnected Redis
        // socket can never delay or suppress the money-at-risk alert.
        pendingManualReviewHolds.set(p.id, payload);
        setCurrentPaymentLockRetention(p.id, true);
        try {
          captureException(err, {
            source: "settle",
            paymentId: p.id,
            reference: p.reference,
            step: "escalate_manual_review_persist",
            reason,
            moneyAtRisk: true,
          });
        } catch {
          // Never suppress hold persistence or retry enqueue if telemetry throws.
        }
        const redisHoldSaved = await writePendingManualReviewHold(p.id, payload);
        if (redisHoldSaved) {
          // Shared Redis hold is confirmed; safe to release the lock normally.
          setCurrentPaymentLockRetention(p.id, false);
        } else {
          try {
            captureException(new Error(`Failed to persist Redis pending hold for ${p.reference}`), {
              source: "settle",
              paymentId: p.id,
              reference: p.reference,
              step: "escalate_manual_review_redis_hold_failed",
              reason,
              moneyAtRisk: true,
            });
          } catch {
            // Continue to bounded retry enqueue.
          }
        }
        await safeEnqueueSettle(p.id, MANUAL_REVIEW_PERSIST_RETRY_MS, {
          persistManualReview: payload,
        });
        return false;
      }

      if (persistedNewAudit) {
        try {
          captureException(new Error(`Manual review required for ${p.reference}: ${reason}`), {
            source: "settle",
            paymentId: p.id,
            reference: p.reference,
            moneyAtRisk: true,
          });
        } catch {
          // Hold is already durably persisted in Postgres; telemetry error must not mark it failed.
        }
      }
      return true;
    });

    if (!lockResult.acquired) {
      // Another worker actively holds the lock for this payment (e.g., mid
      // escrow release); reschedule hold persistence instead of interleaving.
      await safeEnqueueSettle(p.id, PAYMENT_LOCK_CONTENTION_RETRY_MS, {
        persistManualReview: payload,
      });
      return false;
    }
    return lockResult.value;
  });
}

function railNotReached(err: unknown, p: PaymentWithRels) {
  captureException(err, { source: "settle", paymentId: p.id, step: "resolve_manual_review" });
  return conflict("The payout provider could not be asked. Try again in a few minutes.");
}

/** The payout of a payment: the one saved, or the one the rail finds by its reference. */
async function payoutOnRecord(p: PaymentWithRels): Promise<string | null> {
  if (p.payoutRef) return p.payoutRef;
  try {
    return (await submitPayout(p, { isRetry: true, onlyExisting: true })).payoutRef;
  } catch (err) {
    // The merchant may have changed their account since: it is still this payment's transfer.
    if (err instanceof PaymongoResponseMismatchError && err.payoutRef) return err.payoutRef;
    // The rail has none, cannot tell, or was never sent one: the admin decides.
    if (
      requiresImmediateManualReview(err) ||
      err instanceof PreSendPayoutError ||
      (err instanceof PaymongoAmbiguousError && err.cause instanceof PaymongoPreSendError)
    ) {
      return null;
    }
    throw railNotReached(err, p);
  }
}

/** What an admin found at the rail for a payment on hold. */
export type HeldPaymentAnswer =
  | {
      outcome: "paid";
      payoutRef?: string;
      /** The amount the merchant got, when the admin accepts one other than the payment's. */
      paidPhp?: string;
    }
  | {
      outcome: "not_paid";
      /** The admin looked for the payout at the rail themselves, where HeyPay cannot. */
      checkedAtRail?: boolean;
    };

/**
 * Ends a manual-review hold with an admin's answer. "paid" names the transfer that
 * paid the merchant, and settlement then finishes the payment. "not_paid" refunds
 * the payer. The rail is asked first wherever a transfer is known, and an answer it
 * contradicts is refused. A transfer for another amount than the payment's counts
 * only when the admin names that amount. A payout to a QR code cannot be looked up
 * without its id, so "not_paid" then needs the admin's word that they looked.
 */
export async function resolvePayoutManualReview(
  paymentId: string,
  answer: HeldPaymentAnswer,
  actor: { id: string; ip?: string },
): Promise<PaymentStatus> {
  const locked = await tryWithPaymentLock(paymentId, async () => {
    const p = await loadPayment(paymentId);
    if (isTerminal(p.status) || !(await isUnderManualReview(db, p.id))) {
      throw conflict("This payment is not on hold for a check.");
    }
    const payoutRef = (answer.outcome === "paid" && answer.payoutRef) || (await payoutOnRecord(p));
    if (payoutRef) {
      const taken = await db.payment.findFirst({
        where: { payoutRef, id: { not: p.id } },
        select: { reference: true },
      });
      if (taken) throw conflict(`Transfer ${payoutRef} belongs to payment ${taken.reference}.`);
      const status = await payoutRailFor(p)
        .getPayoutStatus(payoutRef)
        .catch((err: unknown) => {
          // An answer that contradicts itself is why such a payment is on hold. It
          // proves no payment, and does not outweigh an admin who saw there was none.
          if (err instanceof PaymongoResponseMismatchError) return null;
          throw railNotReached(err, p);
        });
      if (status?.madeFor && status.madeFor !== p.reference) {
        throw conflict(`Transfer ${payoutRef} was made for payment ${status.madeFor}.`);
      }
      const expectedPhp = (answer.outcome === "paid" && answer.paidPhp) || p.amountPhp.toString();
      const paid = status?.state === "SETTLED" && status.netPhp?.equals(expectedPhp);
      const contradicted = status !== null && status.state !== "FAILED";
      if (answer.outcome === "paid" ? !paid : contradicted) {
        const amount = status?.netPhp ? ` for ₱${status.netPhp.toFixed(2)}` : "";
        const says = status ? `is ${status.railStatus ?? status.state}${amount}` : "is unclear";
        throw conflict(
          `The payout provider says transfer ${payoutRef} ${says}, which does not match.`,
        );
      }
    } else if (answer.outcome === "paid") {
      throw badRequest("Enter the id of the transfer that paid the merchant.");
    } else if (!p.merchant && p.payoutRequestedAt && !answer.checkedAtRail) {
      throw conflict(
        "HeyPay asked for this payout and cannot look up what became of it. " +
          "Look for it in the payout provider's dashboard first.",
        { reason: PAYOUT_NOT_CHECKED_REASON },
      );
    }

    const to =
      answer.outcome === "paid" ? PaymentStatus.PAYOUT_SUBMITTED : PaymentStatus.REFUND_PENDING;
    const detail = { action: "admin.resolve", actorId: actor.id, ...answer };
    await db.$transaction(async (tx) => {
      if (p.status !== to) await applyTransition(tx, p, to, detail);
      await tx.payment.update({
        where: { id: p.id },
        data:
          answer.outcome === "paid"
            ? { failureReason: null, payoutRef }
            : { failureReason: "An admin checked that the merchant was not paid" },
      });
      await tx.auditLog.create({
        data: {
          actorId: actor.id,
          action: PAYOUT_MANUAL_REVIEW_RESOLVED_ACTION,
          target: p.id,
          metadata: {
            reference: p.reference,
            ...answer,
            ...(answer.outcome === "paid" && { payoutRef }),
          },
          ip: actor.ip,
        },
      });
    });
    await clearPendingManualReviewHoldEverywhere(p.id);
    return to;
  });
  if (!locked.acquired) throw conflict("This payment is being worked on. Try again in a moment.");
  await queues.enqueueSettle(paymentId);
  return locked.value;
}

// STELLAR_CONFIRMED → PAYOUT_SUBMITTED (decrypt bank acct in-memory)
async function stepRequestPayout(p: PaymentWithRels): Promise<void> {
  let payoutRef = p.payoutRef;
  if (!payoutRef) {
    const isRetryAfterClaim = Boolean(p.payoutRequestedAt);
    let onlyExisting = false;
    // A request an earlier run had already claimed is finished, not judged again:
    // since that claim no refund was possible, the rail may already hold the
    // payout, and asking again is safe while inside the rail's idempotency window.
    if (p.payoutRequestedAt) {
      const elapsed = Date.now() - p.payoutRequestedAt.getTime();
      if (elapsed >= PAYOUT_AMBIGUOUS_RETRY_WINDOW_MS) {
        // Past the safe idempotency window (~20h vs PayMongo's ~24h): do NOT
        // automatically re-POST; hold for manual reconciliation instead.
        await escalatePayoutManualReview(p, "payout_ambiguous_window_expired", {
          payoutRequestedAt: p.payoutRequestedAt.toISOString(),
        });
        return;
      }
      if (p.escrowJobId) {
        // Past the deadline the payer may have taken the crypto back since the
        // claim. A payout the rail already has is still followed to its end, but
        // a new one is not sent.
        const hold = await escrowHold(p);
        if (hold === "unknown") {
          await safeEnqueueSettle(p.id, PAYOUT_RECHECK_MS);
          return;
        }
        onlyExisting = hold !== "held";
      }
      // Nor is a new one sent to a bank account or QR code that is not approved.
      if (p.merchant && p.merchant.status !== MerchantStatus.ACTIVE) onlyExisting = true;
    } else {
      if (p.escrowJobId) {
        // A payout is only requested against crypto the escrow still holds, with
        // time left on it. This is also what stops a payment from going on after
        // the worker was down past the deadline, or after the payer took it back.
        const hold = await escrowHold(p);
        // Never start a payout for crypto the payer is already entitled to take back.
        if (hold === "expired") {
          await cancelAtDeadline(p);
          return;
        }
        // The payer already has it: paying the merchant now would pay for a refund.
        if (hold === "refunded") throw new Error(ESCROW_EXPIRED_REASON);
        if (hold === "unknown") {
          // The contract cannot be read; the payout waits until it can.
          await safeEnqueueSettle(p.id, PAYOUT_RECHECK_MS);
          return;
        }
      }
      // Suspended since the payer confirmed, or their new bank account or QR code is
      // not approved yet: the payer gets their crypto back instead.
      if (p.merchant && p.merchant.status !== MerchantStatus.ACTIVE) {
        throw new Error("The merchant cannot take payments right now");
      }
      if (!(await claimPayoutRequest(p))) {
        // A refund of this payment (or another payout worker) has claimed it; re-check shortly.
        await safeEnqueueSettle(p.id, PAYOUT_RECHECK_MS);
        return;
      }
    }
    // The rail retries internally with the payment reference as its idempotency
    // key, so a retried request never pays the merchant twice.
    let res: PayoutResult;
    try {
      res = await submitPayout(p, { isRetry: isRetryAfterClaim, onlyExisting });
    } catch (err) {
      // ONLY a definitive rejection on a fresh first claim (zero prior ambiguity)
      // may trigger an automatic crypto refund. Once a previous worker already
      // claimed `payoutRequestedAt`, any later error (including 401/422 after key
      // rotation) stays ambiguous and MUST NOT auto-refund.
      if (!isRetryAfterClaim && isDefinitivePayoutRejection(err)) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new DefinitiveFirstAttemptRejectionError(msg, err);
      }
      if (requiresImmediateManualReview(err)) {
        await escalatePayoutManualReview(p, manualReviewReasonCode(err), {
          isRetryAfterClaim,
          step: "request_payout",
        });
        return;
      }
      captureException(err, {
        source: "settle",
        paymentId: p.id,
        reference: p.reference,
        step: "request_payout_ambiguous",
        isRetryAfterClaim,
        moneyAtRisk: true,
      });
      const alreadyAudited = await db.auditLog
        .findFirst({
          where: { action: "payment.payout_outcome_ambiguous", target: p.id },
          select: { id: true },
        })
        .catch(() => null);
      if (!alreadyAudited) {
        await safeAudit({
          action: "payment.payout_outcome_ambiguous",
          target: p.id,
          metadata: {
            reference: p.reference,
            isRetryAfterClaim,
            reason: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
          },
        });
      }
      await safeEnqueueSettle(p.id, PAYOUT_RECHECK_MS);
      return;
    }
    payoutRef = res.payoutRef;
    try {
      await db.payment.update({ where: { id: p.id }, data: { payoutRef } });
      capturePayoutEvent("payment_payout_submitted", p, {
        payout_ref: payoutRef,
        xendit_payload: railPayload(res.raw),
      });
    } catch (err) {
      // PayMongo/Xendit ALREADY accepted the payout (`payoutRef` is known). A local
      // DB/analytics failure here must NEVER reach handleFailure() and refund crypto.
      captureException(err, {
        source: "settle",
        paymentId: p.id,
        reference: p.reference,
        payoutRef,
        step: "persist_payout_ref",
        moneyAtRisk: true,
      });
      await safeEnqueueSettle(p.id, PAYOUT_RECHECK_MS);
      return;
    }
  }
  try {
    await applyTransition(db, p, PaymentStatus.PAYOUT_SUBMITTED, { payoutRef });
  } catch (err) {
    if (isStatusChanged(err)) throw err;
    // Payout is already accepted by the rail; never let a local DB failure refund it.
    captureException(err, {
      source: "settle",
      paymentId: p.id,
      reference: p.reference,
      payoutRef,
      step: "transition_payout_submitted",
      moneyAtRisk: true,
    });
    await safeEnqueueSettle(p.id, PAYOUT_RECHECK_MS);
  }
}

/** Pays the merchant's bank account, or the scanned code when no merchant owns it. */
async function submitPayout(
  p: PaymentWithRels,
  opts: { isRetry?: boolean; onlyExisting?: boolean } = {},
): Promise<PayoutResult> {
  const ref = p.reference;
  const phpAmount = dec(p.amountPhp.toString());
  if (p.merchant) {
    let accountNumber: string;
    try {
      accountNumber = decryptSecret(p.merchant.accountNumber);
    } catch (err) {
      throw new PreSendPayoutError(`Failed to decrypt settlement account for ${ref}`, err);
    }
    return rail.createPayout({
      ref,
      phpAmount,
      bank: {
        bankCode: p.merchant.settlementBankCode,
        accountName: p.merchant.accountName,
        accountNumber,
      },
      receiptEmail: p.merchant.payoutEmail,
      isRetry: opts.isRetry,
      onlyExisting: opts.onlyExisting,
    });
  }
  // A QR payout cannot be looked up by its reference.
  if (opts.onlyExisting) throw new PayoutNotFoundError(ref);
  if (!p.qrphRaw) {
    throw new PreSendPayoutError(`Payment ${ref} has no merchant and no QR code to pay`);
  }
  let targetQrRail: ReturnType<typeof qrRail>;
  try {
    targetQrRail = qrRail({ alreadyAsked: opts.isRetry });
  } catch (err) {
    throw new PreSendPayoutError(err instanceof Error ? err.message : String(err), err);
  }
  return targetQrRail.createQrPayout({
    ref,
    phpAmount,
    qrString: p.qrphRaw,
    payeeName: p.payeeName,
  });
}

/**
 * Marks the payout request as started, in one atomic update that only succeeds
 * while no refund of the payment has started. A refund (the payer's own, or an
 * admin's) takes the opposite claim on the same row, so a payment can never be
 * both paid out and refunded because the two ran at the same moment.
 */
async function claimPayoutRequest(p: PaymentWithRels): Promise<boolean> {
  const claimed = await db.payment.updateMany({
    where: {
      id: p.id,
      status: PaymentStatus.STELLAR_CONFIRMED,
      payoutRef: null,
      payoutRequestedAt: null,
      refundTxHash: null,
      // A refund attempt left unfinished this long has expired without moving
      // anything (the escrow job is still held, or this point is never reached).
      AND: [
        NOT_MANUAL_REVIEW_FILTER,
        MERCHANT_TAKES_PAYMENTS,
        {
          OR: [
            { refundSubmittedAt: null },
            { refundSubmittedAt: { lt: new Date(Date.now() - ESCROW_REFUND_RECLAIM_MS) } },
          ],
        },
      ],
    },
    data: { payoutRequestedAt: new Date() },
  });
  return claimed.count === 1;
}

/** How a transfer ended, refused when the rail says it was made for another payment. */
function ownTransfer(p: PaymentWithRels, status: PayoutStatus): PayoutStatus {
  if (status.madeFor && status.madeFor !== p.reference) {
    throw new PaymongoResponseMismatchError(
      `Transfer ${p.payoutRef} was made for payment ${status.madeFor}, not ${p.reference}`,
    );
  }
  return status;
}

// PAYOUT_SUBMITTED → SETTLED | (FAILED payout throws → refund) | unchanged while pending
async function stepCheckPayout(p: PaymentWithRels): Promise<void> {
  let status: PayoutStatus;
  try {
    status = ownTransfer(p, await payoutRailFor(p).getPayoutStatus(p.payoutRef!));
  } catch (err) {
    if (requiresImmediateManualReview(err)) {
      await escalatePayoutManualReview(p, manualReviewReasonCode(err), {
        payoutRef: p.payoutRef,
        step: "check_payout",
      });
      return;
    }
    // A transient failure while reading payout status must never trigger a crypto
    // refund: the payout is already submitted at the rail and may still succeed.
    captureException(err, {
      source: "settle",
      paymentId: p.id,
      reference: p.reference,
      step: "check_payout",
    });
    await safeEnqueueSettle(p.id, PAYOUT_RECHECK_MS);
    return;
  }
  if (status.state === "PENDING") {
    // Only a merchant payout on Xendit's simulator; a QR payout waits for its result.
    if (p.merchantId && fastSettleEnabled()) return settleOnAccept(p, status);
    // Past the escrow deadline the payer may take the crypto back, so the payout
    // must not go on: stop it first. If the rail cannot stop it any more, the
    // payment stays open and is settled or refunded by how the payout ends.
    if (p.escrowJobId && (await escrowHold(p)) === "expired") {
      const stopped = await cancelPayout(p);
      if (stopped === "manual_review") return;
      if (stopped?.state === "FAILED") {
        capturePayoutEvent(
          "payment_payout_cancelled",
          p,
          payoutResultProperties(p.payoutRef!, stopped),
        );
        await cancelAtDeadline(p);
        return;
      }
      if (stopped?.state === "SETTLED") {
        capturePayoutEvent(
          "payment_payout_settled",
          p,
          payoutResultProperties(p.payoutRef!, stopped),
        );
        await markSettled(p, stopped);
        return;
      }
    }
    // Check again shortly. The webhook usually arrives first; this keeps a
    // payout moving where no webhook can reach us (local dev) or one is missed.
    await safeEnqueueSettle(p.id, PAYOUT_RECHECK_MS);
    return;
  }
  capturePayoutEvent(
    status.state === "SETTLED" ? "payment_payout_settled" : "payment_payout_failed",
    p,
    payoutResultProperties(p.payoutRef!, status),
  );
  if (status.state === "FAILED") {
    throw new PayoutTerminalFailedError(payoutFailedReason(p.payoutRef!, status.failureCode));
  }
  await markSettled(p, status);
}

/** The amount an admin accepted for the payment's transfer, when it was not the payment's own. */
async function acceptedAmount(p: PaymentWithRels): Promise<string | null> {
  const answer = await db.auditLog.findFirst({
    where: { action: PAYOUT_MANUAL_REVIEW_RESOLVED_ACTION, target: p.id },
    orderBy: { createdAt: "desc" },
    select: { metadata: true },
  });
  return (answer?.metadata as { paidPhp?: string } | null | undefined)?.paidPhp ?? null;
}

/**
 * PAYOUT_SUBMITTED → SETTLED. Returns false when the escrow release has to be
 * retried first (or when reported settlement amount contradicts `amountPhp`),
 * leaving the payment where it was.
 */
async function markSettled(
  p: PaymentWithRels,
  status: PayoutStatus,
  detail: Record<string, string | boolean | undefined> = {},
): Promise<boolean> {
  // Verify the rail's settled amount matches the quoted PHP amount before
  // releasing escrow and marking SETTLED (covers both normal polling and the
  // escrow-deadline cancelPayout -> SETTLED branch). Skipped only for Xendit
  // test-mode fastSettle, where the payout is still PENDING at the rail.
  if (detail.fastSettle !== true) {
    const expectedPhp = dec((await acceptedAmount(p)) ?? p.amountPhp.toString());
    if (
      !status.netPhp ||
      !status.netPhp.isFinite() ||
      !status.netPhp.greaterThan(0) ||
      status.netPhp.decimalPlaces() > 2 ||
      !status.netPhp.equals(expectedPhp)
    ) {
      await escalatePayoutManualReview(p, "payout_amount_mismatch", {
        payoutRef: p.payoutRef,
        expectedPhp: expectedPhp.toFixed(2),
        reportedNetPhp: status.netPhp ? status.netPhp.toString() : null,
        railStatus: status.railStatus,
      });
      return false;
    }
  }
  // Re-check manual-review hold right before releasing escrow AND enforce
  // NOT_MANUAL_REVIEW_FILTER atomically on the Payment row inside the
  // settlement transaction so an overlapping worker that commits a hold cannot
  // be overwritten by automatic settlement.
  if (await isUnderManualReview(db, p.id)) return false;
  if (p.escrowJobId && !p.escrowReleaseTxHash && !(await releaseEscrow(p))) return false;
  const feeUnknown = status.feePhp === undefined;
  const feePhp = dec(status.feePhp?.toString() ?? "0");
  const netPhp = status.netPhp
    ? dec(status.netPhp.toString())
    : dec(p.amountPhp.toString()).minus(feePhp);
  const settled = await db.$transaction(async (tx) => {
    if (await isUnderManualReview(tx, p.id)) return false;
    const claimed = await tx.payment.updateMany({
      where: {
        id: p.id,
        status: p.status,
        ...NOT_MANUAL_REVIEW_FILTER,
      },
      data: {
        netSettledPhp: netPhp.toFixed(2),
        payoutFeePhp: feePhp.toFixed(2),
        settledAt: new Date(),
      },
    });
    if (claimed.count === 0) return false;
    await applyTransition(
      tx,
      p,
      PaymentStatus.SETTLED,
      {
        netSettledPhp: netPhp.toFixed(2),
        ...(feeUnknown ? { feeUnknown: true } : { payoutFeePhp: feePhp.toFixed(2) }),
        ...detail,
      },
      { extraWhere: NOT_MANUAL_REVIEW_FILTER },
    );
    return true;
  });
  if (settled) await queueMerchantPaidEmail(p);
  return settled;
}

/** Never throws: the payment is settled, whether or not its email could be queued. */
async function queueMerchantPaidEmail(p: PaymentWithRels): Promise<void> {
  if (!p.merchantId) return; // a code no shop owns: there is no shop to tell
  try {
    await queues.enqueueMerchantPaidEmail(p.id);
  } catch (err) {
    captureException(err, {
      source: "settle",
      paymentId: p.id,
      reference: p.reference,
      step: "queue_merchant_email",
    });
  }
}

/**
 * Fast settle (Xendit test key only, see `fastSettleEnabled`): a payout Xendit
 * has accepted is treated as paid, so nobody waits out the test simulator. The
 * payout keeps running at Xendit; `verifyFastSettle` records how it really ended.
 */
async function settleOnAccept(p: PaymentWithRels, status: PayoutStatus): Promise<void> {
  const settled = await markSettled(p, status, { fastSettle: true, railStatus: status.railStatus });
  if (!settled) return;
  capturePayoutEvent(
    "payment_payout_fast_settled",
    p,
    payoutResultProperties(p.payoutRef!, status),
  );
  await queues.enqueueSettle(p.id, { delayMs: PAYOUT_RECHECK_MS });
}

/**
 * Asks Xendit how a fast-settled payout really ended and records the answer
 * once. The payment stays SETTLED either way: a payout that failed after the
 * payer was told it was sent is reported for a person to look at.
 */
async function verifyFastSettle(p: PaymentWithRels): Promise<void> {
  if (!p.payoutRef) return;
  const settled = await db.paymentEvent.findFirst({
    where: {
      paymentId: p.id,
      toStatus: PaymentStatus.SETTLED,
      detail: { path: ["fastSettle"], equals: true },
    },
  });
  if (!settled) return;
  const recorded = await db.auditLog.findFirst({
    where: { action: FAST_SETTLE_OUTCOME, target: p.id },
  });
  if (recorded) return;

  const status = await payoutRailFor(p).getPayoutStatus(p.payoutRef);
  const overdue = Date.now() - settled.createdAt.getTime() > FAST_SETTLE_VERIFY_WINDOW_MS;
  if (status.state === "PENDING" && !overdue) {
    await queues.enqueueSettle(p.id, { delayMs: PAYOUT_RECHECK_MS });
    return;
  }
  await audit({
    action: FAST_SETTLE_OUTCOME,
    target: p.id,
    metadata: {
      reference: p.reference,
      payoutRef: p.payoutRef,
      railState: status.state,
      railStatus: status.railStatus,
      failureCode: status.failureCode,
    },
  });
  if (status.state === "SETTLED") {
    capturePayoutEvent("payment_payout_settled", p, payoutResultProperties(p.payoutRef, status));
    return;
  }
  if (status.state === "FAILED") {
    capturePayoutEvent("payment_payout_failed", p, payoutResultProperties(p.payoutRef, status));
  }
  captureException(
    new Error(
      status.state === "FAILED"
        ? `Fast-settled payout ${p.payoutRef} failed: ${status.failureCode ?? "unknown reason"}`
        : `Fast-settled payout ${p.payoutRef} is still pending at Xendit`,
    ),
    { source: "settle", paymentId: p.id, reference: p.reference, fastSettle: true },
  );
}

/**
 * Where an escrowed payment's crypto stands: `held` with time left (or already
 * released to the treasury), `expired` when still held past its deadline ledger,
 * `refunded` when the payer has it back, `unknown` when the contract cannot be
 * read. Unknown must never cancel a payment, nor let a payout start.
 */
async function escrowHold(
  p: PaymentWithRels,
): Promise<"held" | "expired" | "refunded" | "unknown"> {
  if (p.refundTxHash) return "refunded";
  try {
    const escrow = escrowFor(p.asset);
    const job = await escrow.getJob(escrowJob(p));
    if (!job) return "unknown";
    if (job.status === "Refunded") return "refunded";
    if (job.status !== "Held") return "held";
    return (await escrow.getLatestLedger()) >= job.deadlineLedger ? "expired" : "held";
  } catch (err) {
    captureException(err, {
      source: "settle",
      paymentId: p.id,
      reference: p.reference,
      step: "escrow_hold",
    });
    return "unknown";
  }
}

/**
 * Asks the rail to stop the payment's payout. Null when the rail could not be
 * asked: not knowing must never cancel a payment whose payout may still be paid.
 */
async function cancelPayout(p: PaymentWithRels): Promise<PayoutStatus | "manual_review" | null> {
  try {
    return await payoutRailFor(p).cancelPayout(p.payoutRef!);
  } catch (err) {
    if (requiresImmediateManualReview(err)) {
      await escalatePayoutManualReview(p, manualReviewReasonCode(err), {
        payoutRef: p.payoutRef,
        step: "payout_cancel",
      });
      return "manual_review";
    }
    captureException(err, {
      source: "settle",
      paymentId: p.id,
      reference: p.reference,
      step: "payout_cancel",
    });
    return null;
  }
}

/**
 * The escrow deadline passed and no payout can be paid any more (it was stopped,
 * or never requested): the payment cannot proceed. It moves to REFUND_PENDING and
 * waits there for the payer to take the crypto back from the escrow themselves;
 * the settle job does not refund it.
 */
async function cancelAtDeadline(p: PaymentWithRels): Promise<void> {
  if (await isUnderManualReview(db, p.id)) return;
  const cancelled = await db.$transaction(async (tx) => {
    if (await isUnderManualReview(tx, p.id)) return false;
    // Only while the payment's payout is as this job saw it and no manual-review
    // hold has been stamped on the row. If another job has started a payout
    // request or escalated the payment meanwhile, do not cancel it.
    const still = await tx.payment.updateMany({
      where: {
        id: p.id,
        status: p.status,
        payoutRef: p.payoutRef,
        payoutRequestedAt: p.payoutRequestedAt,
        ...NOT_MANUAL_REVIEW_FILTER,
      },
      data: { failureReason: PAYMENT_CANCELLED_REASON },
    });
    if (still.count === 0) return false;
    await applyTransition(
      tx,
      p,
      PaymentStatus.REFUND_PENDING,
      {
        failureReason: PAYMENT_CANCELLED_REASON,
        [AWAITS_PAYER_REFUND_DETAIL]: true,
      },
      { extraWhere: NOT_MANUAL_REVIEW_FILTER },
    );
    return true;
  });
  if (!cancelled) return;
  await audit({
    action: "payment.cancelled_at_escrow_deadline",
    target: p.id,
    metadata: { reference: p.reference, payoutRef: p.payoutRef, escrowJobId: p.escrowJobId },
  });
}

/** Whether the payment's latest move to REFUND_PENDING left the refund to the payer. */
async function awaitsPayerRefund(paymentId: string): Promise<boolean> {
  const latest = await db.paymentEvent.findFirst({
    where: { paymentId, toStatus: PaymentStatus.REFUND_PENDING },
    orderBy: { createdAt: "desc" },
  });
  const detail = latest?.detail as Record<string, unknown> | null | undefined;
  return detail?.[AWAITS_PAYER_REFUND_DETAIL] === true;
}

/** The REFUND_PENDING event of a payment its payer took back after the deadline. */
function expiredEvent(paymentId: string) {
  return db.paymentEvent.findFirst({
    where: {
      paymentId,
      toStatus: PaymentStatus.REFUND_PENDING,
      detail: { path: [ESCROW_EXPIRED_DETAIL], equals: true },
    },
  });
}

/**
 * A payment its payer took back from the escrow may still be paid out by the
 * rail, because the payout was already running. Records how that payout ended, once.
 * One that succeeded means the merchant was paid and the payer refunded, which
 * a person has to follow up; the payment stays REFUNDED.
 */
async function verifyExpiredPayout(p: PaymentWithRels): Promise<void> {
  if (!p.payoutRef) return;
  const expired = await expiredEvent(p.id);
  if (!expired) return;
  const recorded = await db.auditLog.findFirst({
    where: { action: EXPIRED_PAYOUT_OUTCOME, target: p.id },
  });
  if (recorded) return;

  const status = await payoutRailFor(p).getPayoutStatus(p.payoutRef);
  const overdue = Date.now() - expired.createdAt.getTime() > FAST_SETTLE_VERIFY_WINDOW_MS;
  if (status.state === "PENDING" && !overdue) {
    await queues.enqueueSettle(p.id, { delayMs: PAYOUT_RECHECK_MS });
    return;
  }
  await audit({
    action: EXPIRED_PAYOUT_OUTCOME,
    target: p.id,
    metadata: {
      reference: p.reference,
      payoutRef: p.payoutRef,
      railState: status.state,
      railStatus: status.railStatus,
      failureCode: status.failureCode,
    },
  });
  if (status.state === "FAILED") return; // nobody was paid; the refund stands alone
  captureException(
    new Error(
      status.state === "SETTLED"
        ? `Payout ${p.payoutRef} was paid after the payer took ${p.reference} back from the escrow`
        : `Payout ${p.payoutRef} of ${p.reference}, refunded from the escrow, is still pending at the rail`,
    ),
    { source: "settle", paymentId: p.id, reference: p.reference, moneyAtRisk: true },
  );
}

/**
 * The fee an escrow deposit charged, or null when it cannot be read. Never
 * throws: the deposit has landed, and a failure here must not route the payment
 * to FAILED while its crypto sits in the escrow. An unread fee is reported so a
 * person can correct the payer's balance.
 */
const escrowFeeMemo = (p: { reference: string }) => `${p.reference} escrow network fee`;

async function escrowFeeCharged(p: PaymentWithRels): Promise<Decimal | null> {
  const txHash = p.stellarTxHash;
  try {
    // A deposit whose hash was lost has no transaction to read the fee from.
    if (!txHash) throw new Error(`Escrow deposit for ${p.reference} has no saved tx hash`);
    const fee = await withRetry(() => escrowFor(p.asset).getFeeCharged(txHash), {
      label: "escrow.getFeeCharged",
    });
    if (fee) return fee;
    throw new Error(`Soroban RPC has no result for escrow deposit ${txHash}`);
  } catch (err) {
    captureException(err, {
      source: "settle",
      paymentId: p.id,
      reference: p.reference,
      step: "escrow_fee",
    });
    return null;
  }
}

/**
 * Pays the held crypto to the treasury once the merchant has been paid. Returns
 * false when the release has to be retried. A failed release must never route to
 * a refund, because the merchant already has the PHP, so the payment stays
 * PAYOUT_SUBMITTED, is re-checked shortly, and the reconcile job re-drives it too.
 */
async function releaseEscrow(p: PaymentWithRels): Promise<boolean> {
  // Re-check manual-review hold AND verify our distributed lock lease is still
  // actively held right before submitting an irreversible on-chain escrow release:
  // now, and again when the treasury's turn has come, which can be a while later.
  const stillWanted = async () =>
    !(await isUnderManualReview(db, p.id)) && (await assertCurrentPaymentLockHeld(p.id));
  if (!(await stillWanted())) return false;
  const escrow = escrowFor(p.asset);
  const jobId = escrowJob(p);
  try {
    const released = await escrow.release(jobId, stillWanted);
    if (!released) return false;
    const { txHash } = released;
    await db.payment.update({ where: { id: p.id }, data: { escrowReleaseTxHash: txHash } });
    return true;
  } catch (err) {
    if (err instanceof EscrowContractError && err.code === "NotHeld") {
      const job = await escrow.getJob(jobId);
      // An earlier attempt released it but never saved the hash.
      if (job?.status === "Released") return true;
      if (job?.status === "Refunded") {
        // The payer took the crypto back after the deadline, yet the merchant was
        // paid: the treasury is short and a person must follow up. The payer has
        // their crypto, so the payment is refunded, never settled; failing here
        // sends it down the refund path, which closes it as REFUNDED.
        await audit({
          action: "payment.escrow_refunded_before_release",
          target: p.id,
          metadata: { reference: p.reference, escrowJobId: p.escrowJobId },
        });
        throw new EscrowAlreadyRefundedOnChainError(ESCROW_EXPIRED_REASON);
      }
    }
    captureException(err, {
      source: "settle",
      paymentId: p.id,
      reference: p.reference,
      step: "escrow_release",
    });
    await queues.enqueueSettle(p.id, { delayMs: PAYOUT_RECHECK_MS });
    return false;
  }
}

// REFUND_PENDING → REFUNDED (send crypto back from the treasury; credit payer; alert admin)
async function stepRefund(p: PaymentWithRels): Promise<void> {
  if (p.escrowJobId) return stepRefundEscrow(p);
  const wallet = p.payer.wallet!;
  // Send back exactly what reached the treasury. The Stellar fee the payer paid
  // was consumed by the network and is not recoverable.
  const { asset, assetAmount } = legs(p);

  let txHash = p.refundTxHash;
  if (!txHash) {
    if (p.refundSubmittedAt) {
      // A previous attempt started a send but never recorded its hash, so it may
      // have landed. Sending again could refund twice; a person has to check.
      await audit({
        action: "payment.refund_unverified",
        target: p.id,
        metadata: { reference: p.reference, asset, amount: assetAmount.toFixed(7) },
      });
      throw new Error(
        `Refund for ${p.reference} may already have been sent; verify the treasury on-chain`,
      );
    }
    const encryptedSecret = treasurySecret();
    // Claim the send atomically. Two settle jobs can run for one payment (a webhook
    // and a re-check); only the one that sets the marker may send the refund.
    const claimed = await db.payment.updateMany({
      where: { id: p.id, refundSubmittedAt: null, refundTxHash: null },
      data: { refundSubmittedAt: new Date() },
    });
    if (claimed.count === 0) return; // another job is sending it
    try {
      const res = await walletService.sendAsset({
        encryptedSecret,
        destination: wallet.stellarPublicKey,
        asset,
        amount: assetAmount,
        memo: `refund ${p.reference}`,
      });
      txHash = res.txHash;
    } catch (err) {
      // Horizon rejected the transaction outright, so nothing moved and a retry
      // is safe. Any other failure is ambiguous and keeps the marker.
      if ((err as Error).name === "StellarSubmitError") {
        await db.payment.update({ where: { id: p.id }, data: { refundSubmittedAt: null } });
      }
      throw err;
    }
    await db.payment.update({ where: { id: p.id }, data: { refundTxHash: txHash } });
  }

  const landed = await withRetry(() => walletService.confirmTx(txHash), { label: "confirmTx" });
  if (!landed) throw new Error(`Refund transaction ${txHash} did not confirm`);

  await creditRefund(p, txHash);
}

// REFUND_PENDING → REFUNDED for an escrowed payment: the contract returns the held
// crypto to the payer (`refund`, signed by the treasury as the escrow admin). A
// payment its payer already took back with `refund_after_timeout` arrives here
// with that refund's hash saved, and is only confirmed and closed.
//
// The refund is asked of the instance that holds the payment's asset, and an
// instance pays out only its own token: a USDC payment comes back as USDC.
async function stepRefundEscrow(p: PaymentWithRels): Promise<void> {
  const escrow = escrowFor(p.asset);
  const jobId = escrowJob(p);
  let txHash = p.refundTxHash;
  // Cancelled at the escrow deadline: the crypto is the payer's to take back.
  if (!txHash && (await awaitsPayerRefund(p.id))) {
    // Taking it back through HeyPay is still under way.
    if (
      p.refundSubmittedAt &&
      Date.now() - p.refundSubmittedAt.getTime() < ESCROW_REFUND_RECLAIM_MS
    ) {
      return;
    }
    // It can also be back without HeyPay having heard: the answer was lost, or a
    // payer who paid from their own wallet called the contract themselves. The
    // contract says so; if it is, the payment is closed, with no hash to show for it.
    if ((await escrowHold(p)) !== "refunded") return;
    await creditRefund(p, null);
    return;
  }
  if (!txHash) {
    // Check on-chain first: if the escrow job was already refunded (e.g. payer
    // reclaimed after deadline, or an earlier refund landed without saving its
    // hash), close cleanly without requiring the admin signer or sending another tx.
    const existingJob = await escrow.getJob(jobId).catch(() => null);
    if (existingJob?.status !== "Refunded") {
      treasurySecret(); // fail before claiming if the admin key is missing
      // Claim the refund atomically, as in stepRefund. A marker left by a crashed
      // attempt is not ambiguous here: the contract refunds a job at most once, and
      // get_job says whether it did. It is reclaimed once that attempt has expired.
      const claimed = await db.payment.updateMany({
        where: {
          id: p.id,
          refundTxHash: null,
          OR: [
            { refundSubmittedAt: null },
            { refundSubmittedAt: { lt: new Date(Date.now() - ESCROW_REFUND_RECLAIM_MS) } },
          ],
        },
        data: { refundSubmittedAt: new Date() },
      });
      if (claimed.count === 0) return; // another job is refunding it
      try {
        txHash = (await escrow.refund(jobId)).txHash;
      } catch (err) {
        if (err instanceof EscrowContractError && err.code === "NotHeld") {
          const job = await escrow.getJob(jobId);
          // Released means the treasury has the crypto; a person has to refund it.
          if (job?.status !== "Refunded") throw err;
          // An earlier attempt refunded it but never saved the hash.
        } else {
          // Nothing moved, so the claim is dropped and a retry is safe.
          if (escrowCallMovedNothing(err)) {
            await db.payment.update({ where: { id: p.id }, data: { refundSubmittedAt: null } });
          }
          throw err;
        }
      }
      if (txHash) {
        await db.payment.update({ where: { id: p.id }, data: { refundTxHash: txHash } });
      }
    }
  } else {
    // Saved by an earlier run that stopped before crediting; a fresh refund above
    // only returns once its transaction has succeeded.
    const landed = await withRetry(() => walletService.confirmTx(txHash!), {
      label: "confirmTx",
    });
    if (!landed) throw new Error(`Refund transaction ${txHash} did not confirm`);
  }

  await creditRefund(p, txHash);
  // After the payer's own refund the payout may still be paid; see how it ends.
  if (p.payoutRef && (await expiredEvent(p.id))) {
    await queues.enqueueSettle(p.id, { delayMs: PAYOUT_RECHECK_MS });
  }
}

/**
 * Credits the refunded crypto back to the payer's balance once, marks the payment
 * REFUNDED and audits it. `txHash` is null only for an escrow refund whose hash
 * was lost; the contract's job status proved it landed. A payment paid from the
 * payer's own wallet has no HeyPay balance to credit and is only closed.
 */
async function creditRefund(p: PaymentWithRels, txHash: string | null): Promise<void> {
  const asset = p.asset;
  const assetAmount = heldAmount(p);
  await db.$transaction(async (tx) => {
    // The contract pays a refund to the account the deposit came from. For a
    // payer who paid from their own wallet that is their own account, and
    // HeyPay keeps no balance for it to credit.
    if (!p.externalPublicKey) await creditRefundEntry(tx, p, txHash);
    await applyTransition(tx, p, PaymentStatus.REFUNDED, {
      asset,
      refundedAsset: assetAmount.toFixed(7),
      refundTxHash: txHash,
      ...(p.externalPublicKey && { refundedTo: p.externalPublicKey }),
    });
  });
  await audit({
    action: "payment.refunded",
    target: p.id,
    metadata: {
      reference: p.reference,
      asset,
      refundedAsset: assetAmount.toFixed(7),
      refundTxHash: txHash,
      reason: p.failureReason ?? "settlement failed after crypto moved",
    },
  });
}

/**
 * Writes the wallet entry that returns a payment's crypto to the payer's balance,
 * at most once per payment. Shared with the payer's own escrow refund, which
 * credits the balance while the payment is still in flight.
 */
export async function creditRefundEntry(
  tx: TxClient,
  p: Parameters<typeof legs>[0] & {
    id: string;
    reference: string;
    payer: { wallet: { id: string } | null };
  },
  txHash: string | null,
): Promise<boolean> {
  const wallet = p.payer.wallet!;
  const { asset, assetAmount } = legs(p);
  // Two jobs crediting one refund take turns, so the second finds the first's entry.
  await lockWallet(tx, wallet.id);
  const existing = await tx.walletTransaction.findFirst({
    where: { paymentId: p.id, type: "REFUND_CREDIT" },
  });
  if (existing) return false;
  // The deposit poller watches the payer's wallet too and may have already
  // recorded this incoming transfer as a deposit. If so the balance is
  // credited; relabel the entry rather than credit it a second time.
  const seen = txHash
    ? await tx.walletTransaction.findUnique({ where: { stellarTxHash: txHash } })
    : null;
  if (seen) {
    await tx.walletTransaction.update({
      where: { id: seen.id },
      data: { type: "REFUND_CREDIT", paymentId: p.id, memo: `refund ${p.reference}` },
    });
    return true;
  }
  const balanceAfter = await creditAsset(tx, wallet.id, asset, assetAmount);
  await tx.walletTransaction.create({
    data: {
      walletId: wallet.id,
      type: "REFUND_CREDIT",
      asset,
      amount: assetAmount.toFixed(7),
      balanceAfter: balanceAfter.toFixed(7),
      stellarTxHash: txHash,
      paymentId: p.id,
      memo: `refund ${p.reference}`,
    },
  });
  return true;
}

/**
 * Debits the Soroban fee the payer's wallet paid for its own escrow refund, so
 * the balance matches the chain. The entry shares the refund's tx hash, which is
 * unique on WalletTransaction, so it carries none. A null fee could not be read
 * and is written down to be taken off later.
 */
export async function debitRefundFee(
  tx: TxClient,
  p: { id: string; reference: string; payer: { wallet: { id: string } | null } },
  fee: Decimal | null,
  txHash: string,
): Promise<void> {
  const wallet = p.payer.wallet!;
  const memo = `${p.reference} escrow refund network fee`;
  if (!fee) {
    await recordUnreadFee(tx, {
      walletId: wallet.id,
      paymentId: p.id,
      txHash,
      booked: null,
      memo,
    });
    return;
  }
  const xlmAfter = await debitUnheld(tx, wallet.id, "XLM", fee);
  await tx.walletTransaction.create({
    data: {
      walletId: wallet.id,
      type: "PAYMENT_DEBIT",
      asset: "XLM",
      amount: fee.negated().toFixed(7),
      balanceAfter: xlmAfter.toFixed(7),
      paymentId: p.id,
      memo,
    },
  });
}

// --- analytics ---

/**
 * A fiat payout event, sent to the merchant being paid and to the payer who paid,
 * so either side's timeline in PostHog shows where the PHP went.
 */
function capturePayoutEvent(
  event: string,
  p: PaymentWithRels,
  extra: Record<string, string | number | undefined>,
): void {
  const m = p.merchant;
  const props = {
    payment_id: p.id,
    reference: p.reference,
    merchant_id: p.merchantId,
    asset: p.asset,
    ...assetContract(p.asset),
    amount_php: Number(p.amountPhp),
    payer_wallet_address: p.externalPublicKey ?? p.payer.wallet?.stellarPublicKey,
    stellar_tx_hash: p.stellarTxHash,
    ...(m
      ? {
          bank_code: m.settlementBankCode,
          bank_name: m.settlementBankName,
          bank_account_last4: m.accountNumberLast4,
        }
      : { unregistered_qr: true }),
    ...extra,
  };
  if (m) captureUserEvent(event, { id: m.userId, role: "MERCHANT" }, props);
  captureUserEvent(event, { id: p.payerId, role: "PAYER" }, props);
}

function payoutResultProperties(
  payoutRef: string,
  status: PayoutStatus,
): Record<string, string | number | undefined> {
  return {
    payout_ref: payoutRef,
    xendit_status: status.railStatus,
    failure_code: status.failureCode,
    net_php: status.netPhp ? Number(status.netPhp) : undefined,
    xendit_payload: railPayload(status.raw),
  };
}

// --- failure routing ---
async function handleFailure(p: PaymentWithRels, err: unknown): Promise<void> {
  const reason = err instanceof Error ? err.message : String(err);
  const current = await db.payment.findUniqueOrThrow({ where: { id: p.id } });
  if (isTerminal(current.status)) return;
  // Sent, or perhaps sent: the crypto may have moved even though this step failed.
  const depositMayBeOut =
    current.status === PaymentStatus.STELLAR_SUBMITTED ||
    (current.status === PaymentStatus.AUTHORIZED &&
      (current.escrowJobId !== null || current.stellarTxHash !== null));

  // Settlement failures are handled here (not rethrown), so report them explicitly.
  // A failure after the crypto moved routes to refund — flag it as money-at-risk.
  captureException(err, {
    source: "settle",
    paymentId: p.id,
    reference: p.reference,
    status: current.status,
    moneyAtRisk: depositMayBeOut || XLM_MOVED.has(current.status),
  });

  if (depositMayBeOut) {
    // An error here says nothing about the deposit. The payment and its hold stay
    // as they are until the confirm step hears from the chain.
    await safeEnqueueSettle(p.id, PAYOUT_RECHECK_MS);
    return;
  }

  if (current.status === PaymentStatus.REFUND_PENDING) {
    // The payer is still owed their crypto, so a failed refund stays pending
    // rather than closing as FAILED; the reconcile job re-drives it. Why the payment
    // is being refunded is kept, because the payer is told it.
    if (!current.failureReason) {
      await db.payment.update({ where: { id: p.id }, data: { failureReason: reason } });
    }
    // The treasury was busy with another payment: the refund need not wait for that job.
    if (err instanceof EscrowNotSentError) await safeEnqueueSettle(p.id, PAYOUT_RECHECK_MS);
    return;
  }

  // Payout safety invariant: once a payout may have been sent to the rail
  // (PAYOUT_SUBMITTED, or STELLAR_CONFIRMED with payoutRequestedAt set), NEVER
  // automatically transition to REFUND_PENDING on an arbitrary local/network
  // error. Only an explicit terminal FAILED payout or a verified first-attempt
  // pre-send/4xx rejection may trigger an automatic crypto refund.
  if (
    current.status === PaymentStatus.PAYOUT_SUBMITTED &&
    !(err instanceof PayoutTerminalFailedError) &&
    !(err instanceof EscrowAlreadyRefundedOnChainError)
  ) {
    return;
  }
  if (
    current.status === PaymentStatus.STELLAR_CONFIRMED &&
    current.payoutRequestedAt !== null &&
    !(err instanceof DefinitiveFirstAttemptRejectionError)
  ) {
    return;
  }

  if (XLM_MOVED.has(current.status)) {
    // Crypto already left the wallet → refund branch (unless another overlapping
    // job has flagged this payment for manual review).
    if (await isUnderManualReview(db, p.id)) return;
    const movedToRefund = await db.$transaction(async (tx) => {
      if (await isUnderManualReview(tx, p.id)) return false;
      const claimed = await tx.payment.updateMany({
        where: {
          id: p.id,
          status: current.status,
          ...NOT_MANUAL_REVIEW_FILTER,
        },
        data: { failureReason: reason },
      });
      if (claimed.count === 0) return false;
      await applyTransition(
        tx,
        current,
        PaymentStatus.REFUND_PENDING,
        { failureReason: reason },
        { extraWhere: NOT_MANUAL_REVIEW_FILTER },
      );
      return true;
    });
    if (!movedToRefund || (await isUnderManualReview(db, p.id))) return;
    await queues.enqueueSettle(p.id); // drive REFUND_PENDING → REFUNDED
    return;
  }

  // Pre-move failure → FAILED; release any reservation still held.
  await db.$transaction(async (tx) => {
    // Nothing was held for a payer who signs with their own wallet.
    if (!p.externalPublicKey && current.status === PaymentStatus.AUTHORIZED) {
      await releaseReservations(tx, p.payer.wallet!.id, p);
    }
    await tx.payment.update({ where: { id: p.id }, data: { failureReason: reason } });
    await applyTransition(tx, current, PaymentStatus.FAILED, { failureReason: reason });
  });
}

/** Undo the holds taken at confirm — the asset leg and, for issued assets, the XLM fee. */
async function releaseReservations(
  tx: TxClient,
  walletId: string,
  p: Parameters<typeof legs>[0],
): Promise<void> {
  const { asset, assetAmount, xlmFee } = legs(p);
  await releaseAsset(tx, walletId, asset, assetAmount);
  if (xlmFee) await releaseAsset(tx, walletId, "XLM", xlmFee);
}
