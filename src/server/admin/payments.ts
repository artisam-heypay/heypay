import "server-only";
import { prisma } from "@/server/db";
import { PaymentStatus } from "@/generated/prisma/client";
import { dec, Decimal } from "@/lib/money";
import type { PaymentAsset } from "@/lib/assets";
import { enqueueSettle } from "@/server/queue/queues";
import {
  isPaymentUnderManualReview,
  resolvePayoutManualReview,
  type HeldPaymentAnswer,
} from "@/server/queue/jobs/settle";
import { audit } from "@/server/auth/audit";
import { conflict, notFound } from "@/lib/errors";
import { MANUAL_REVIEW_FAILURE_PREFIX } from "@/lib/payment-status";
import { payeeName } from "@/lib/payee";
import { encodeCursor, decodeCursor, type Page } from "./pagination";

export type AdminPaymentRow = {
  id: string;
  reference: string;
  status: PaymentStatus;
  payerUsername: string;
  merchantName: string;
  amountPhp: Decimal;
  asset: PaymentAsset;
  /** Crypto debited from the payer, denominated in `asset`. */
  amountAsset: Decimal;
  payoutRef: string | null;
  failureReason: string | null;
  createdAt: Date;
};
export type AdminPaymentEvent = {
  id: string;
  fromStatus: PaymentStatus | null;
  toStatus: PaymentStatus;
  detail: unknown;
  createdAt: Date;
};
export type AdminPaymentDetail = AdminPaymentRow & {
  events: AdminPaymentEvent[];
  stellarTxHash: string | null;
  payoutRef: string | null;
  refundTxHash: string | null;
};

const ROW_INCLUDE = {
  payer: { select: { username: true } },
  merchant: { select: { businessName: true } },
} as const;

function toRow(p: {
  id: string;
  reference: string;
  status: PaymentStatus;
  amountPhp: unknown;
  asset: PaymentAsset;
  amountAsset: unknown;
  payoutRef: string | null;
  failureReason: string | null;
  createdAt: Date;
  payer: { username: string };
  merchant: { businessName: string } | null;
  payeeName: string | null;
}): AdminPaymentRow {
  return {
    id: p.id,
    reference: p.reference,
    status: p.status,
    payerUsername: p.payer.username,
    merchantName: payeeName(p),
    amountPhp: dec(String(p.amountPhp)),
    asset: p.asset,
    amountAsset: dec(String(p.amountAsset)),
    payoutRef: p.payoutRef,
    failureReason: p.failureReason,
    createdAt: p.createdAt,
  };
}

export async function listAdminPayments(input: {
  cursor?: string;
  limit: number;
  status?: PaymentStatus;
  heldOnly?: boolean;
  q?: string;
}): Promise<Page<AdminPaymentRow>> {
  const filters: Record<string, unknown>[] = [];
  if (input.heldOnly) {
    filters.push({
      failureReason: { startsWith: MANUAL_REVIEW_FAILURE_PREFIX },
      status: { notIn: ["SETTLED", "FAILED", "REFUNDED", "CANCELLED"] },
    });
  } else if (input.status) {
    filters.push({ status: input.status });
  }
  if (input.q)
    filters.push({
      OR: [
        { reference: { contains: input.q, mode: "insensitive" } },
        { payer: { username: { contains: input.q, mode: "insensitive" } } },
        { merchant: { businessName: { contains: input.q, mode: "insensitive" } } },
        { payeeName: { contains: input.q, mode: "insensitive" } },
      ],
    });
  const cur = input.cursor ? decodeCursor(input.cursor) : null;
  if (cur)
    filters.push({
      OR: [{ createdAt: { lt: cur.createdAt } }, { createdAt: cur.createdAt, id: { lt: cur.id } }],
    });
  const rows = await prisma.payment.findMany({
    where: filters.length ? { AND: filters } : {},
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: input.limit + 1,
    include: ROW_INCLUDE,
  });
  const sliced = rows.slice(0, input.limit);
  const items = sliced.map(toRow);
  const nextCursor = rows.length > input.limit ? encodeCursor(sliced[sliced.length - 1]!) : null;
  return { items, nextCursor };
}

export async function getAdminPayment(id: string): Promise<AdminPaymentDetail | null> {
  const p = await prisma.payment.findUnique({
    where: { id },
    include: { ...ROW_INCLUDE, events: { orderBy: { createdAt: "asc" } } },
  });
  if (!p) return null;
  return {
    ...toRow(p),
    stellarTxHash: p.stellarTxHash,
    payoutRef: p.payoutRef,
    refundTxHash: p.refundTxHash,
    events: p.events.map((e) => ({
      id: e.id,
      fromStatus: e.fromStatus,
      toStatus: e.toStatus,
      detail: e.detail,
      createdAt: e.createdAt,
    })),
  };
}

// Statuses from which a retry makes no sense (already done / refund track / called off).
const NON_RETRYABLE: PaymentStatus[] = ["SETTLED", "REFUND_PENDING", "REFUNDED", "CANCELLED"];

export async function retryPayment(input: {
  id: string;
  actorId: string;
  ip?: string;
}): Promise<{ id: string; status: PaymentStatus }> {
  const p = await prisma.payment.findUnique({
    where: { id: input.id },
    select: { id: true, status: true },
  });
  if (!p) throw notFound("Payment not found");
  if (NON_RETRYABLE.includes(p.status)) {
    throw conflict(`Cannot retry a ${p.status} payment`, { status: p.status });
  }
  if (await isPaymentUnderManualReview(p.id)) {
    throw conflict("This payment is on hold. Say whether the merchant was paid.");
  }
  await prisma.paymentEvent.create({
    data: {
      paymentId: p.id,
      fromStatus: p.status,
      toStatus: p.status,
      detail: { action: "admin.retry", actorId: input.actorId },
    },
  });
  await enqueueSettle(p.id);
  await audit({
    actorId: input.actorId,
    action: "admin.payment.retry",
    target: p.id,
    metadata: { fromStatus: p.status },
    ip: input.ip,
  });
  return { id: p.id, status: p.status };
}

// A refund sends real crypto out of the HeyPay treasury, so it is only allowed
// once the payer's crypto is confirmed there and before any payout has started.
// Earlier, the crypto may never have arrived; later, the merchant may already be
// paid — a failed payout routes itself to refund automatically.
const REFUNDABLE: PaymentStatus[] = ["STELLAR_CONFIRMED"];

export async function refundPayment(input: {
  id: string;
  actorId: string;
  ip?: string;
}): Promise<{ id: string; status: PaymentStatus }> {
  const p = await prisma.payment.findUnique({
    where: { id: input.id },
    select: { id: true, status: true },
  });
  if (!p) throw notFound("Payment not found");
  if (!REFUNDABLE.includes(p.status)) {
    throw conflict(`Cannot refund a ${p.status} payment`, { status: p.status });
  }
  // Atomic, and only while no payout request has started: the settle job takes the
  // opposite claim on the same row, so the merchant is never paid for a payment
  // refunded here.
  await prisma.$transaction(async (tx) => {
    const moved = await tx.payment.updateMany({
      where: { id: p.id, status: p.status, payoutRequestedAt: null, payoutRef: null },
      data: { status: "REFUND_PENDING", failureReason: "Admin-initiated refund" },
    });
    if (moved.count === 0) {
      throw conflict("A payout has already been requested for this payment.", {
        status: p.status,
      });
    }
    await tx.paymentEvent.create({
      data: {
        paymentId: p.id,
        fromStatus: p.status,
        toStatus: "REFUND_PENDING",
        detail: { action: "admin.refund", actorId: input.actorId },
      },
    });
  });
  await enqueueSettle(p.id);
  await audit({
    actorId: input.actorId,
    action: "admin.payment.refund",
    target: p.id,
    metadata: { fromStatus: p.status },
    ip: input.ip,
  });
  return { id: p.id, status: "REFUND_PENDING" };
}

/** Ends a manual-review hold with what the admin found at the payout provider. */
export async function resolveHeldPayment(input: {
  id: string;
  actorId: string;
  answer: HeldPaymentAnswer;
  ip?: string;
}): Promise<{ id: string; status: PaymentStatus }> {
  const exists = await prisma.payment.findUnique({
    where: { id: input.id },
    select: { id: true },
  });
  if (!exists) throw notFound("Payment not found");
  const status = await resolvePayoutManualReview(input.id, input.answer, {
    id: input.actorId,
    ip: input.ip,
  });
  return { id: input.id, status };
}
