import "server-only";
import { prisma } from "@/server/db";
import { dec, Decimal } from "@/lib/money";
import { MANUAL_REVIEW_FAILURE_PREFIX, PAYOUT_PENDING_ALERT_MS } from "@/lib/payment-status";
import { payeeName } from "@/lib/payee";
import type { PaymentStatus, Prisma } from "@/generated/prisma/client";

export type AdminOverview = {
  counts: {
    users: number;
    payers: number;
    merchants: number;
    activeMerchants: number;
    pendingReviewMerchants: number;
    payments: number;
    settledPayments: number;
    failedPayments: number;
  };
  volume: { totalXlm: Decimal; totalPhpSettled: Decimal };
  heldPayments: Array<{
    id: string;
    reference: string;
    merchantName: string;
    amountPhp: Decimal;
    failureReason: string | null;
    status: PaymentStatus;
    createdAt: Date;
  }>;
  stuckPayouts: Array<{
    id: string;
    reference: string;
    merchantName: string;
    amountPhp: Decimal;
    payoutRef: string;
    pendingSince: Date;
    createdAt: Date;
  }>;
  recentFailures: Array<{
    id: string;
    reference: string;
    merchantName: string;
    amountPhp: Decimal;
    failureReason: string | null;
    status: PaymentStatus;
    createdAt: Date;
  }>;
};

/**
 * Payments that went wrong: those that failed outright, and those whose payout
 * failed and were refunded (or are being refunded) to the payer. A payment the
 * payer called off is CANCELLED, not a failure.
 */
const FAILED_WHERE: Prisma.PaymentWhereInput = {
  OR: [
    { status: "FAILED" },
    { status: { in: ["REFUND_PENDING", "REFUNDED"] }, failureReason: { not: null } },
  ],
};

export async function getOverview(): Promise<AdminOverview> {
  const stuckCutoff = new Date(Date.now() - PAYOUT_PENDING_ALERT_MS);
  const [
    users,
    payers,
    merchants,
    activeMerchants,
    pendingReviewMerchants,
    payments,
    settledPayments,
    failedPayments,
    settledXlmAgg,
    settledPhpAgg,
    held,
    stuckPayoutRows,
    failures,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { role: "PAYER" } }),
    prisma.merchant.count(),
    prisma.merchant.count({ where: { status: "ACTIVE" } }),
    prisma.merchant.count({ where: { status: "PENDING_REVIEW" } }),
    prisma.payment.count(),
    prisma.payment.count({ where: { status: "SETTLED" } }),
    prisma.payment.count({ where: FAILED_WHERE }),
    // `amountAsset` is denominated in the payment's asset, so an XLM total must
    // filter to XLM-funded payments rather than summing USDT into it. PHP settled
    // is asset-independent and stays a plain sum.
    prisma.payment.aggregate({
      where: { status: "SETTLED", asset: "XLM" },
      _sum: { amountAsset: true },
    }),
    prisma.payment.aggregate({
      where: { status: "SETTLED" },
      _sum: { netSettledPhp: true },
    }),
    prisma.payment.findMany({
      where: {
        failureReason: { startsWith: MANUAL_REVIEW_FAILURE_PREFIX },
        status: { notIn: ["SETTLED", "FAILED", "REFUNDED", "CANCELLED"] },
      },
      orderBy: { createdAt: "asc" },
      take: 10,
      include: { merchant: { select: { businessName: true } } },
    }),
    prisma.payment.findMany({
      where: {
        status: "PAYOUT_SUBMITTED",
        payoutRef: { not: null },
        AND: [
          {
            OR: [
              { failureReason: null },
              { NOT: { failureReason: { startsWith: MANUAL_REVIEW_FAILURE_PREFIX } } },
            ],
          },
          {
            OR: [
              { payoutRequestedAt: { lte: stuckCutoff } },
              { payoutRequestedAt: null, updatedAt: { lte: stuckCutoff } },
            ],
          },
        ],
      },
      orderBy: { createdAt: "asc" },
      take: 10,
      include: { merchant: { select: { businessName: true } } },
    }),
    prisma.payment.findMany({
      where: FAILED_WHERE,
      orderBy: { createdAt: "desc" },
      take: 5,
      include: { merchant: { select: { businessName: true } } },
    }),
  ]);

  const mapItem = (p: (typeof failures)[number]) => ({
    id: p.id,
    reference: p.reference,
    merchantName: payeeName(p),
    amountPhp: dec(p.amountPhp.toString()),
    failureReason: p.failureReason,
    status: p.status,
    createdAt: p.createdAt,
  });

  return {
    counts: {
      users,
      payers,
      merchants,
      activeMerchants,
      pendingReviewMerchants,
      payments,
      settledPayments,
      failedPayments,
    },
    volume: {
      totalXlm: dec(settledXlmAgg._sum.amountAsset?.toString() ?? "0"),
      totalPhpSettled: dec(settledPhpAgg._sum.netSettledPhp?.toString() ?? "0"),
    },
    heldPayments: held.map(mapItem),
    stuckPayouts: stuckPayoutRows
      .filter((p): p is typeof p & { payoutRef: string } => typeof p.payoutRef === "string")
      .map((p) => ({
        id: p.id,
        reference: p.reference,
        merchantName: payeeName(p),
        amountPhp: dec(p.amountPhp.toString()),
        payoutRef: p.payoutRef,
        pendingSince: p.payoutRequestedAt ?? p.updatedAt,
        createdAt: p.createdAt,
      })),
    recentFailures: failures.map(mapItem),
  };
}
