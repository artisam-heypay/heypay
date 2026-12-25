// src/app/api/payments/[id]/route.ts
import { route, json } from "@/lib/http";
import { requireUser } from "@/server/auth/sessions";
import { db } from "@/server/db";
import { notFound, forbidden } from "@/lib/errors";
import { payeeName } from "@/lib/payee";
import { isManualReviewFailureReason } from "@/lib/payment-status";
import { stellarTxUrl } from "@/lib/stellar-explorer";
import { escrowSelfRefundState } from "@/server/payments/escrow-self-refund";

export const GET = route(async (req, ctx) => {
  const user = await requireUser();
  const payment = await db.payment.findUnique({
    where: { id: ctx.params.id! },
    include: {
      events: { orderBy: { createdAt: "asc" } },
      merchant: { select: { businessName: true } },
    },
  });
  if (!payment) throw notFound("payment not found");
  if (payment.payerId !== user.id && user.role !== "ADMIN") throw forbidden("not your payment");
  // Only the payer can take a payment back from the escrow. Reading the escrow
  // asks the Soroban RPC, so it is done on request (the detail drawer), not on
  // every status poll.
  const escrowRefund =
    req.nextUrl.searchParams.get("escrow") === "1" && payment.payerId === user.id
      ? await escrowSelfRefundState(payment)
      : null;
  // Who sent the crypto back: the payer themselves after the escrow's deadline,
  // HeyPay through the escrow, or HeyPay from the treasury (no escrow).
  const selfRefunded =
    payment.refundTxHash && payment.escrowJobId
      ? await db.auditLog.findFirst({
          where: { action: "payment.escrow_self_refund", target: payment.id },
          select: { id: true },
        })
      : null;
  // `networkFeeXlm` is only Stellar's base fee. What the escrow deposit really cost
  // is known once it has landed.
  const escrowFeeXlm = payment.events
    .map((e) => (e.detail as { debitedEscrowFeeXlm?: string } | null)?.debitedEscrowFeeXlm)
    .find(Boolean);
  const expired = payment.events.some(
    (e) => (e.detail as Record<string, unknown> | null)?.escrowExpired === true,
  );
  const refundKind = !payment.refundTxHash
    ? null
    : selfRefunded || expired
      ? "timeout"
      : payment.escrowJobId
        ? "escrow"
        : "treasury";

  return json({
    payment: {
      id: payment.id,
      reference: payment.reference,
      status: payment.status,
      amountPhp: payment.amountPhp.toFixed(2),
      quotedRate: payment.quotedRate.toFixed(8),
      asset: payment.asset,
      amountAsset: payment.amountAsset.toFixed(7),
      networkFeeXlm: payment.networkFeeXlm.toFixed(7),
      escrowFeeXlm: escrowFeeXlm ?? null,
      netSettledPhp: payment.netSettledPhp?.toFixed(2) ?? null,
      merchantName: payeeName(payment),
      stellarTxHash: payment.stellarTxHash,
      stellarTxUrl: payment.stellarTxHash ? stellarTxUrl(payment.stellarTxHash) : null,
      refundTxHash: payment.refundTxHash,
      refundTxUrl: payment.refundTxHash ? stellarTxUrl(payment.refundTxHash) : null,
      refundKind,
      escrowed: Boolean(payment.escrowJobId),
      escrowReleaseTxHash: payment.escrowReleaseTxHash,
      escrowReleaseTxUrl: payment.escrowReleaseTxHash
        ? stellarTxUrl(payment.escrowReleaseTxHash)
        : null,
      escrowRefund,
      // The payout provider's own id for the peso transfer to the merchant.
      payoutRef: payment.payoutRef,
      failureReason:
        user.role !== "ADMIN" && isManualReviewFailureReason(payment.failureReason)
          ? null
          : payment.failureReason,
      quoteExpiresAt: payment.quoteExpiresAt?.toISOString() ?? null,
      settledAt: payment.settledAt?.toISOString() ?? null,
      createdAt: payment.createdAt.toISOString(),
    },
    events: payment.events.map((e) => ({
      fromStatus: e.fromStatus,
      toStatus: e.toStatus,
      detail: e.detail,
      createdAt: e.createdAt.toISOString(),
    })),
  });
});
