// src/server/queue/jobs/deposit-poller.ts
import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { redis } from "@/server/redis";
import { walletService, type IncomingPayment } from "@/server/stellar/wallet";
import { dec, Decimal } from "@/lib/money";
import { enabledAssets, isIssuedAsset, type PaymentAsset } from "@/lib/assets";
import { isAssetConfigured, TRUSTLINE_XLM_REQUIREMENT } from "@/server/stellar/assets";
import {
  creditAsset,
  getAssetBalance,
  getAssetBalances,
  lockWallet,
  markTrustlineEstablished,
} from "@/server/wallet/balances";
import { captureUserEvent } from "@/server/observability/analytics";
import { assetContract } from "@/server/observability/payment-trail";

const cursorKey = (walletId: string) => `horizon:cursor:${walletId}`;

/** Enabled assets we can actually recognise on-chain (issued ones need an issuer). */
function creditableAssets(): PaymentAsset[] {
  return enabledAssets().filter(isAssetConfigured);
}

/**
 * Add the trustlines an enabled issued asset needs, without asking the payer.
 *
 * Stellar cannot be talked out of requiring a trustline — the network rejects an
 * untrusted incoming payment — so the only way to spare the payer the step is to
 * do it for them, which a custodial wallet can. It costs 0.5 XLM of extra
 * reserve per line plus a fee, so it waits until the wallet is funded; an
 * unfunded account simply cannot hold one.
 *
 * Best-effort: a failure here must never fail a deposit sync. The payer can
 * still trigger it manually from the prefund screen.
 */
async function autoEstablishTrustlines(
  wallet: { id: string; userId: string; stellarPublicKey: string; encryptedSecret: string },
  assets: readonly PaymentAsset[],
): Promise<void> {
  for (const asset of assets) {
    const { available } = await getAssetBalance(db, wallet.id, "XLM");
    if (available.lessThan(dec(TRUSTLINE_XLM_REQUIREMENT))) return; // not funded enough (yet)
    try {
      const result = await walletService.establishTrustline({
        encryptedSecret: wallet.encryptedSecret,
        asset,
      });
      await markTrustlineEstablished(wallet.id, asset, result.txHash);
      if (!result.alreadyEstablished) {
        // Custodial wallets belong to payers only.
        captureUserEvent(
          "wallet_trustline_added",
          { id: wallet.userId, role: "PAYER" },
          {
            asset,
            ...assetContract(asset),
            automatic: true,
            wallet_address: wallet.stellarPublicKey,
            stellar_tx_hash: result.txHash,
          },
        );
      }
    } catch (err) {
      console.error("[deposit-poll] auto-trustline failed", {
        walletId: wallet.id,
        asset,
        error: (err as Error).message,
      });
    }
  }
}

/** Credits one incoming operation, at most once. False when it is already in the wallet. */
async function creditDeposit(walletId: string, item: IncomingPayment): Promise<boolean> {
  const amount = dec(item.amount.toString());
  return db.$transaction(async (tx) => {
    await lockWallet(tx, walletId);
    if (await tx.walletTransaction.findUnique({ where: { stellarOpId: item.id } })) return false;
    const sameTx = await tx.walletTransaction.findUnique({ where: { stellarTxHash: item.txHash } });
    if (
      sameTx &&
      sameTx.walletId === walletId &&
      sameTx.stellarOpId === null &&
      sameTx.asset === item.asset &&
      amount.equals(sameTx.amount.toString())
    ) {
      // Already recorded by its hash alone: a refund HeyPay sent, or a deposit from
      // before operations were told apart. Its transaction may have paid this wallet
      // several times, and the one recorded is the one for the same amount.
      await tx.walletTransaction.update({
        where: { id: sameTx.id },
        data: { stellarOpId: item.id },
      });
      return false;
    }
    const after = await creditAsset(tx, walletId, item.asset, amount);
    await tx.walletTransaction.create({
      data: {
        walletId,
        type: "PREFUND_DEPOSIT",
        asset: item.asset,
        amount: amount.toFixed(7),
        balanceAfter: after.toFixed(7),
        stellarTxHash: sameTx ? null : item.txHash,
        stellarOpId: item.id,
        memo: `deposit from ${item.from}`,
      },
    });
    return true;
  });
}

export async function syncWalletDeposits(walletId: string): Promise<{
  balanceXlm: Decimal;
  balances: Record<string, Decimal>;
  newDeposits: number;
}> {
  const wallet = await db.custodialWallet.findUniqueOrThrow({ where: { id: walletId } });
  const assets = creditableAssets();
  const cursor = (await redis.get(cursorKey(walletId))) ?? undefined;
  const { items, cursor: newCursor } = await walletService.listIncomingPayments(
    wallet.stellarPublicKey,
    cursor,
    assets,
  );

  let newDeposits = 0;

  for (const item of items) {
    // A clash means another job wrote an entry for the same transaction a moment
    // ago (a refund, or a deposit to another wallet). Looked at again, that entry
    // says whether this operation is still to be credited.
    const credited = await creditDeposit(walletId, item).catch((err: unknown) => {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
      return creditDeposit(walletId, item);
    });
    if (!credited) continue;
    newDeposits++;
    captureUserEvent(
      "wallet_deposit_received",
      { id: wallet.userId, role: "PAYER" },
      {
        asset: item.asset,
        ...assetContract(item.asset),
        amount: item.amount.toNumber(),
        wallet_address: wallet.stellarPublicKey,
        from_address: item.from,
        stellar_tx_hash: item.txHash,
      },
    );
  }

  // A trustline can appear without any payment arriving (that's the whole point:
  // it must exist *before* the asset can be received), so it can't be inferred
  // from the payment stream — ask Horizon. Only when an issued asset is enabled,
  // to keep XLM-only deployments at exactly one Horizon call per sync.
  const issued = assets.filter(isIssuedAsset);
  if (issued.length > 0) {
    const onChain = await walletService.getBalances(wallet.stellarPublicKey, issued);
    const missing: PaymentAsset[] = [];
    for (const b of onChain) {
      if (b.trustline) await markTrustlineEstablished(walletId, b.asset);
      else missing.push(b.asset);
    }
    if (missing.length > 0) await autoEstablishTrustlines(wallet, missing);
  }

  if (newCursor) await redis.set(cursorKey(walletId), newCursor);
  await db.custodialWallet.update({ where: { id: walletId }, data: { lastSyncedAt: new Date() } });

  const balances: Record<string, Decimal> = {};
  for (const b of await getAssetBalances(db, walletId, assets)) balances[b.asset] = b.cached;
  return { balanceXlm: balances.XLM ?? dec("0"), balances, newDeposits };
}

export async function processDepositPollJob(): Promise<void> {
  const wallets = await db.custodialWallet.findMany({ select: { id: true } });
  for (const w of wallets) {
    try {
      await syncWalletDeposits(w.id);
    } catch (err) {
      console.error("[deposit-poll] wallet sync failed", {
        walletId: w.id,
        error: (err as Error).message,
      });
    }
  }
}
