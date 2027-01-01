// src/server/wallet/unread-fees.ts
//
// An escrow call charges the payer's wallet a fee that is known only once the
// network answers for it. When it does not answer in time the payment goes on,
// and the fee is written down here so that it is still taken off the balance.
import "server-only";
import { db } from "@/server/db";
import { dec, type Decimal } from "@/lib/money";
import { captureException } from "@/server/observability/error-tracking";
import type { TxClient } from "@/server/payments/state-machine";
import { escrowFor } from "@/server/stellar/escrow";
import { debitUnheld, lockWallet } from "@/server/wallet/balances";

const MAX_PER_RUN = 50;
// The Stellar RPC keeps a transaction for at most 7 days.
const READABLE_MS = 7 * 24 * 60 * 60_000;

/** Writes down a fee that could not be read, in the transaction that books the rest. */
export async function recordUnreadFee(
  tx: TxClient,
  input: {
    walletId: string;
    paymentId: string;
    txHash: string;
    /** The part of the fee already taken off the balance. */
    booked: Decimal | null;
    /** For the wallet entry the fee gets once it is read. */
    memo: string;
  },
): Promise<void> {
  await tx.unreadFee.create({
    data: {
      walletId: input.walletId,
      paymentId: input.paymentId,
      txHash: input.txHash,
      bookedXlm: (input.booked ?? dec("0")).toFixed(7),
      memo: input.memo,
    },
  });
}

/** Takes the fees that can be read by now off their wallets, each one once. */
export async function resolveUnreadFees(): Promise<{ checked: number; resolved: number }> {
  const open = await db.unreadFee.findMany({
    where: { resolvedAt: null, createdAt: { gt: new Date(Date.now() - READABLE_MS) } },
    orderBy: { createdAt: "asc" },
    take: MAX_PER_RUN,
  });
  let resolved = 0;
  for (const row of open) {
    try {
      // Any instance can read any transaction's fee.
      const charged = await escrowFor("XLM").getFeeCharged(row.txHash);
      if (!charged) continue;
      const fee = charged.minus(dec(row.bookedXlm.toString()));
      const taken = await db.$transaction(async (tx) => {
        await lockWallet(tx, row.walletId);
        const claimed = await tx.unreadFee.updateMany({
          where: { id: row.id, resolvedAt: null },
          data: { resolvedAt: new Date() },
        });
        if (claimed.count === 0) return false;
        if (fee.greaterThan(0)) {
          const balanceAfter = await debitUnheld(tx, row.walletId, "XLM", fee);
          await tx.walletTransaction.create({
            data: {
              walletId: row.walletId,
              type: "PAYMENT_DEBIT",
              asset: "XLM",
              amount: fee.negated().toFixed(7),
              balanceAfter: balanceAfter.toFixed(7),
              paymentId: row.paymentId,
              memo: row.memo,
            },
          });
        }
        return true;
      });
      if (taken) resolved++;
    } catch (err) {
      captureException(err, {
        source: "unread_fee.resolve",
        walletId: row.walletId,
        paymentId: row.paymentId,
        txHash: row.txHash,
      });
    }
  }
  return { checked: open.length, resolved };
}
