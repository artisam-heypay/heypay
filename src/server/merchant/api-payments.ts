// src/server/merchant/api-payments.ts
//
// A payment as the merchant API shows it.
import "server-only";
import { z } from "zod";
import type { ApiMode, Payment, PaymentStatus, Prisma } from "@/generated/prisma/client";
import { notFound } from "@/lib/errors";
import { NEVER_PAID } from "@/lib/payment-status";
import { stellarTxUrl } from "@/lib/stellar-explorer";
import { db } from "@/server/db";

export const API_PAYMENT_STATUSES = ["PROCESSING", "PAID", "REFUNDED", "FAILED"] as const;
export type ApiPaymentStatus = (typeof API_PAYMENT_STATUSES)[number];

/** HeyPay's internal steps, as the four outcomes an order needs. */
export function apiPaymentStatus(status: PaymentStatus): ApiPaymentStatus {
  switch (status) {
    case "SETTLED":
      return "PAID";
    case "REFUNDED":
      return "REFUNDED";
    case "FAILED":
      return "FAILED";
    default:
      return "PROCESSING";
  }
}

/** One escrow transaction: its hash, and where anyone can look it up. */
type EscrowTx = { txHash: string; url: string } | null;
export type EscrowProof = { deposit: EscrowTx; release: EscrowTx; refund: EscrowTx };

const tx = (hash: string | null): EscrowTx =>
  hash ? { txHash: hash, url: stellarTxUrl(hash) } : null;

/** The payment's escrow transactions, or null when it did not go through the escrow. */
export function escrowProof(
  p: Pick<Payment, "escrowJobId" | "stellarTxHash" | "escrowReleaseTxHash" | "refundTxHash">,
): EscrowProof | null {
  if (!p.escrowJobId) return null;
  return {
    deposit: tx(p.stellarTxHash),
    release: tx(p.escrowReleaseTxHash),
    refund: tx(p.refundTxHash),
  };
}

export type ApiPayment = {
  id: string;
  reference: string;
  status: ApiPaymentStatus;
  checkoutId: string | null;
  orderRef: string | null;
  amountPhp: string;
  asset: string;
  amountAsset: string;
  escrow: EscrowProof | null;
  createdAt: string;
  settledAt: string | null;
};

const WITH_ORDER = { checkout: { select: { orderRef: true } } } satisfies Prisma.PaymentInclude;

function serialize(p: Prisma.PaymentGetPayload<{ include: typeof WITH_ORDER }>): ApiPayment {
  return {
    id: p.id,
    reference: p.reference,
    status: apiPaymentStatus(p.status),
    checkoutId: p.checkoutId,
    orderRef: p.checkout?.orderRef ?? null,
    amountPhp: p.amountPhp.toFixed(2),
    asset: p.asset,
    amountAsset: p.amountAsset.toFixed(7),
    escrow: escrowProof(p),
    createdAt: p.createdAt.toISOString(),
    settledAt: p.settledAt?.toISOString() ?? null,
  };
}

/**
 * The payments a key may see. A live key sees everything paid to the merchant
 * but test checkouts, codes scanned at the counter included; a test key sees
 * only payments of test checkouts.
 */
function visibleTo(merchantId: string, mode: ApiMode): Prisma.PaymentWhereInput {
  return {
    merchantId,
    status: { notIn: NEVER_PAID },
    ...(mode === "TEST"
      ? { checkout: { mode: "TEST" } }
      : { OR: [{ checkoutId: null }, { checkout: { mode: "LIVE" } }] }),
  };
}

const STATUS_WHERE: Record<ApiPaymentStatus, Prisma.PaymentWhereInput> = {
  PAID: { status: "SETTLED" },
  REFUNDED: { status: "REFUNDED" },
  FAILED: { status: "FAILED" },
  PROCESSING: { status: { notIn: ["SETTLED", "REFUNDED", "FAILED"] } },
};

export const apiPaymentsQuery = z.object({
  status: z.enum(API_PAYMENT_STATUSES).optional(),
  orderRef: z.string().trim().min(1).max(64).optional(),
  cursor: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export async function listApiPayments(
  caller: { merchant: { id: string }; mode: ApiMode },
  q: z.infer<typeof apiPaymentsQuery>,
): Promise<{ data: ApiPayment[]; nextCursor: string | null }> {
  const rows = await db.payment.findMany({
    where: {
      AND: [
        visibleTo(caller.merchant.id, caller.mode),
        q.status ? STATUS_WHERE[q.status] : {},
        q.orderRef ? { checkout: { orderRef: q.orderRef } } : {},
      ],
    },
    include: WITH_ORDER,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    take: q.limit + 1,
  });
  const page = rows.slice(0, q.limit);
  return {
    data: page.map(serialize),
    nextCursor: rows.length > q.limit ? page[page.length - 1]!.id : null,
  };
}

/** Another merchant's payment, or one of the other mode, reads as missing. */
export async function getApiPayment(
  caller: { merchant: { id: string }; mode: ApiMode },
  id: string,
): Promise<ApiPayment> {
  const p = await db.payment.findFirst({
    where: { AND: [visibleTo(caller.merchant.id, caller.mode), { id }] },
    include: WITH_ORDER,
  });
  if (!p) throw notFound("Payment not found.");
  return serialize(p);
}
