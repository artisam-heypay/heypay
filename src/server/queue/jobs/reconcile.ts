// src/server/queue/jobs/reconcile.ts
import "server-only";
import { PaymentStatus } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { payoutRailFor } from "@/server/rails/qr";
import { PaymongoResponseMismatchError } from "@/server/rails/paymongo";
import { walletService } from "@/server/stellar/wallet";
import { enqueueSettle } from "@/server/queue/queues";
import { audit } from "@/server/auth/audit";
import { captureException } from "@/server/observability/error-tracking";
import { dec } from "@/lib/money";
import { PAYOUT_PENDING_ALERT_MS, PAYOUT_PENDING_TOO_LONG_ACTION } from "@/lib/payment-status";
import { enabledAssets } from "@/lib/assets";
import { isAssetConfigured } from "@/server/stellar/assets";
import { getAssetBalances } from "@/server/wallet/balances";
import { resolveUnconfirmedTransfers } from "@/server/payer/send";
import { resolveUnconfirmedSwaps } from "@/server/payer/swap";
import { resolveUnreadFees } from "@/server/wallet/unread-fees";
import {
  escalatePayoutManualReview,
  isManualReviewFailureReason,
  isPaymentUnderManualReview,
  manualReviewReasonCode,
  NOT_MANUAL_REVIEW_FILTER,
  PAYOUT_AMBIGUOUS_RETRY_WINDOW_MS,
  PAYOUT_MANUAL_REVIEW_ACTION,
  PAYOUT_MANUAL_REVIEW_RESOLVED_ACTION,
  tryWithPaymentLock,
} from "@/server/queue/jobs/settle";

// A settle job advances an in-flight payment within seconds; a payment sitting in
// a mid-settlement state longer than this means its worker job was lost, or the
// rail moved on without us. Reconcile re-checks the rail and re-drives it.
const STALE_MS = 2 * 60_000;
// Cap rail calls per run so one reconcile tick can't stampede Xendit.
const MAX_PAYMENTS_PER_RUN = 50;

// A payout carries a rail reference we can authoritatively diff against. This
// is also the fallback for a missed webhook.
const PAYOUT_STATES: PaymentStatus[] = [PaymentStatus.PAYOUT_SUBMITTED];
// Confirmed by the payer, with the deposit still to be sent or to be seen landing.
// If the settle job of such a payment is lost, nothing else moves it on, and the
// payer can no longer cancel it.
const DEPOSIT_STATES: PaymentStatus[] = [PaymentStatus.AUTHORIZED, PaymentStatus.STELLAR_SUBMITTED];

export type ReconcileResult = {
  checked: number; // wallets checked (XLM leg)
  drift: number; // wallets whose cached balance differed from Horizon
  paymentsChecked: number; // stale in-flight payments inspected (PHP payout leg)
  paymentDrift: number; // payments the rail had moved past, or that were stuck
  transfersChecked: number;
  transfersResolved: number;
  swapsChecked: number; // swaps whose outcome was unknown when they were sent
  swapsResolved: number; // of those, the ones recorded or freed in this run
  feesChecked: number; // network fees that could not be read when they were charged
  feesResolved: number; // of those, the ones taken off a wallet in this run
};

export async function processReconcileJob(): Promise<ReconcileResult> {
  // Settle what is still open on the wallets before comparing them with Horizon.
  const swap = await settleOpen("reconcile.swaps", resolveUnconfirmedSwaps);
  const transfer = await settleOpen("reconcile.transfers", resolveUnconfirmedTransfers);
  const fee = await settleOpen("reconcile.fees", resolveUnreadFees);
  const wallet = await reconcileWallets();
  const payment = await reconcilePayments();
  return {
    checked: wallet.checked,
    drift: wallet.drift,
    paymentsChecked: payment.checked,
    paymentDrift: payment.drift,
    transfersChecked: transfer.checked,
    transfersResolved: transfer.resolved,
    swapsChecked: swap.checked,
    swapsResolved: swap.resolved,
    feesChecked: fee.checked,
    feesResolved: fee.resolved,
  };
}

// A failed lookup must not stop the other legs.
async function settleOpen(
  source: string,
  resolve: () => Promise<{ checked: number; resolved: number }>,
) {
  try {
    return await resolve();
  } catch (err) {
    captureException(err, { source });
    return { checked: 0, resolved: 0 };
  }
}

// Crypto leg: diff each custodial wallet's cached balances against Horizon, for
// every enabled asset — an untracked USDT balance is as much a discrepancy as an
// untracked XLM one. A wallet with drift in two assets counts once.
async function reconcileWallets(): Promise<{ checked: number; drift: number }> {
  const wallets = await db.custodialWallet.findMany();
  const assets = enabledAssets().filter(isAssetConfigured);
  let drift = 0;

  for (const wallet of wallets) {
    let onChain;
    try {
      onChain = await walletService.getBalances(wallet.stellarPublicKey, assets);
    } catch (err) {
      console.error("[reconcile] getBalances failed", {
        walletId: wallet.id,
        error: (err as Error).message,
      });
      continue;
    }
    const cachedBalances = await getAssetBalances(db, wallet.id, assets);
    let walletDrifted = false;

    for (const { asset, balance } of onChain) {
      const cached = cachedBalances.find((b) => b.asset === asset)?.cached ?? dec("0");
      if (cached.equals(balance)) continue;
      walletDrifted = true;
      await audit({
        action: "reconcile.drift",
        target: wallet.id,
        metadata: {
          publicKey: wallet.stellarPublicKey,
          asset,
          cached: cached.toFixed(7),
          horizon: balance.toFixed(7),
          delta: balance.minus(cached).toFixed(7),
        },
      });
    }
    if (walletDrifted) drift++;
  }

  return { checked: wallets.length, drift };
}

// PHP payout leg: for each stale in-flight payment, ask the rail where it actually
// is. If the rail has moved past our local status (or the payment is simply
// stuck), flag drift to admin and re-enqueue settle to self-heal.
async function reconcilePayments(): Promise<{ checked: number; drift: number }> {
  const manualReviewCutoff = new Date(Date.now() - PAYOUT_AMBIGUOUS_RETRY_WINDOW_MS);
  // Exclude payments already escalated to manual review so they cannot occupy
  // all MAX_PAYMENTS_PER_RUN slots and starve automatic reconciliation.
  // A payment's newest entry counts: an admin's answer ends its hold.
  const manualReviewRows = await db.auditLog.findMany({
    where: {
      action: { in: [PAYOUT_MANUAL_REVIEW_ACTION, PAYOUT_MANUAL_REVIEW_RESOLVED_ACTION] },
      target: { not: null },
    },
    orderBy: { createdAt: "desc" },
    select: { target: true, action: true },
    distinct: ["target"],
  });
  const manualReviewIds = manualReviewRows
    .filter((r) => r.action !== PAYOUT_MANUAL_REVIEW_RESOLVED_ACTION)
    .map((r) => r.target)
    .filter((id): id is string => typeof id === "string" && id.length > 0);

  // Escalate any expired ambiguous STELLAR_CONFIRMED rows (no saved payoutRef)
  // that lost their final settle re-queue before reaching the 20h cutoff so they
  // never drop out silently without a manual-review alert.
  const expiredUnescalated = await db.payment.findMany({
    where: {
      status: PaymentStatus.STELLAR_CONFIRMED,
      payoutRef: null,
      payoutRequestedAt: { lte: manualReviewCutoff },
      ...(manualReviewIds.length > 0 ? { id: { notIn: manualReviewIds } } : {}),
      ...NOT_MANUAL_REVIEW_FILTER,
    },
    select: { id: true, reference: true, payoutRequestedAt: true },
    orderBy: { payoutRequestedAt: "asc" },
    take: 20,
  });
  for (const row of expiredUnescalated) {
    const locked = await tryWithPaymentLock(row.id, async () => {
      // Re-read inside the per-payment lock so reconcile never places an
      // expired-window hold on a row that another worker already advanced
      // (e.g., saved payoutRef or moved to PAYOUT_SUBMITTED) before the lock.
      const fresh = await db.payment.findUnique({
        where: { id: row.id },
        select: {
          id: true,
          reference: true,
          status: true,
          payoutRef: true,
          payoutRequestedAt: true,
          failureReason: true,
        },
      });
      if (
        !fresh ||
        fresh.status !== PaymentStatus.STELLAR_CONFIRMED ||
        fresh.payoutRef !== null ||
        !fresh.payoutRequestedAt ||
        fresh.payoutRequestedAt > manualReviewCutoff ||
        isManualReviewFailureReason(fresh.failureReason)
      ) {
        return false;
      }
      return escalatePayoutManualReview(fresh, "payout_ambiguous_window_expired", {
        payoutRequestedAt: fresh.payoutRequestedAt.toISOString(),
        escalatedBy: "reconcile",
      });
    });
    if (locked.acquired && locked.value) manualReviewIds.push(row.id);
  }

  const stale = await db.payment.findMany({
    where: {
      updatedAt: { lt: new Date(Date.now() - STALE_MS) },
      ...(manualReviewIds.length > 0 ? { id: { notIn: manualReviewIds } } : {}),
      AND: [NOT_MANUAL_REVIEW_FILTER],
      OR: [
        { status: { in: PAYOUT_STATES } },
        { status: PaymentStatus.REFUND_PENDING },
        {
          // Rows with a saved payoutRef MUST always resume to PAYOUT_SUBMITTED
          // regardless of age; only expired ambiguous rows without a payoutRef
          // are excluded after escalation above.
          status: PaymentStatus.STELLAR_CONFIRMED,
          OR: [
            { payoutRef: { not: null } },
            { payoutRequestedAt: null },
            { payoutRequestedAt: { gt: manualReviewCutoff } },
          ],
        },
        { status: { in: DEPOSIT_STATES } },
      ],
    },
    orderBy: { updatedAt: "asc" },
    take: MAX_PAYMENTS_PER_RUN,
  });

  let drift = 0;
  for (const p of stale) {
    // Acquire the per-payment lock BEFORE polling PayMongo or escalating so
    // reconcile never races an active settle worker or queues a deferred hold
    // that another job can overtake. If another worker currently owns p.id,
    // skip it on this sweep; the active worker handles it.
    await tryWithPaymentLock(p.id, async () => {
      try {
        if (await isPaymentUnderManualReview(p.id)) return;
        const finding = await inspectPayment(p);
        if (!finding) {
          if (p.status === PaymentStatus.PAYOUT_SUBMITTED && p.payoutRef) {
            await alertIfPayoutPendingTooLong(p);
          }
          return;
        }
        drift++;
        await audit({
          action: "reconcile.payment_drift",
          target: p.id,
          metadata: {
            reference: p.reference,
            localStatus: p.status,
            asset: p.asset,
            ...finding,
            ...(p.escrowJobId && { escrowJobId: p.escrowJobId }),
          },
        });
        await enqueueSettle(p.id); // idempotent (jobId = paymentId-status)
      } catch (err) {
        if (err instanceof PaymongoResponseMismatchError) {
          await escalatePayoutManualReview(p, manualReviewReasonCode(err), {
            escalatedBy: "reconcile",
            payoutRef: p.payoutRef,
          });
          return;
        }
        console.error("[reconcile] payment check failed", {
          paymentId: p.id,
          error: (err as Error).message,
        });
        captureException(err, { source: "reconcile", paymentId: p.id, status: p.status });
      }
    });
  }

  return { checked: stale.length, drift };
}

type Finding = { railKind: "payout" | "none"; railState: string } | null;

async function alertIfPayoutPendingTooLong(p: {
  id: string;
  reference: string;
  payoutRef: string | null;
  payoutRequestedAt: Date | null;
  updatedAt: Date;
  amountPhp: { toFixed: (dp?: number) => string };
  asset: string;
}): Promise<void> {
  if (!p.payoutRef) return;
  const pendingSince = p.payoutRequestedAt ?? p.updatedAt;
  const pendingMs = Date.now() - pendingSince.getTime();
  if (pendingMs < PAYOUT_PENDING_ALERT_MS) return;

  const existing = await db.auditLog.findFirst({
    where: { action: PAYOUT_PENDING_TOO_LONG_ACTION, target: p.id },
    select: { id: true },
  });
  if (existing) return;

  const pendingMinutes = Math.floor(pendingMs / 60_000);
  await audit({
    action: PAYOUT_PENDING_TOO_LONG_ACTION,
    target: p.id,
    metadata: {
      reference: p.reference,
      payoutRef: p.payoutRef,
      pendingMinutes,
      payoutRequestedAt: pendingSince.toISOString(),
      amountPhp: p.amountPhp.toFixed(2),
      asset: p.asset,
    },
  });
  console.error("[reconcile] payout pending past 20-minute threshold", {
    paymentId: p.id,
    reference: p.reference,
    payoutRef: p.payoutRef,
    pendingMinutes,
  });
  captureException(
    new Error(`Payout ${p.payoutRef} for ${p.reference} pending for ${pendingMinutes} minutes`),
    {
      source: "reconcile",
      alert: PAYOUT_PENDING_TOO_LONG_ACTION,
      paymentId: p.id,
      reference: p.reference,
      payoutRef: p.payoutRef,
      pendingMinutes,
    },
  );
}

async function inspectPayment(p: {
  status: PaymentStatus;
  payoutRef: string | null;
  merchantId: string | null;
}): Promise<Finding> {
  if (p.status === PaymentStatus.PAYOUT_SUBMITTED && p.payoutRef) {
    const s = await payoutRailFor(p).getPayoutStatus(p.payoutRef);
    // Xendit is terminal but we're still PAYOUT_SUBMITTED → local is behind.
    return s.state === "PENDING" ? null : { railKind: "payout", railState: s.state };
  }
  // STELLAR_CONFIRMED / REFUND_PENDING with no advance, or a deposit
  // nobody has sent or looked for: stuck job.
  return { railKind: "none", railState: "stuck" };
}
