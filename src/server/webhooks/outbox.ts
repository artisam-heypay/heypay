// src/server/webhooks/outbox.ts
//
// The events a merchant's server is waiting for. The worker picks them up from
// the table (server/queue/jobs/deliver-webhook.ts).
import "server-only";
import { randomBytes } from "node:crypto";
import type { PaymentStatus, Prisma, WebhookEventType } from "@/generated/prisma/client";
import { NEVER_PAID } from "@/lib/payment-status";

const MINUTE = 60_000;
/** How long to wait after the first, second, ... failed attempt. */
export const RETRY_AFTER_MS = [MINUTE / 2, 2 * MINUTE, 10 * MINUTE, 60 * MINUTE, 360 * MINUTE];

const EVENT_FOR: Partial<Record<PaymentStatus, WebhookEventType>> = {
  SETTLED: "PAYMENT_PAID",
  REFUNDED: "PAYMENT_REFUNDED",
  FAILED: "PAYMENT_FAILED",
};

export const newEventId = (): string => `evt_${randomBytes(12).toString("hex")}`;

/**
 * Writes down the event a payment's new status calls for, if its shop asked to
 * be told. This runs inside the transaction that moves the money, so it only
 * looks up the shop's address and inserts a row: nothing in it may fail for what
 * the data says. The message itself is written when it is sent.
 */
export async function recordPaymentEvent(
  client: Prisma.TransactionClient,
  payment: { id: string; merchantId: string | null },
  from: PaymentStatus,
  to: PaymentStatus,
): Promise<void> {
  const type = EVENT_FOR[to];
  // One that failed before the payer confirmed it charged nobody.
  if (!type || !payment.merchantId || NEVER_PAID.includes(from)) return;
  const { merchantId } = payment;
  const endpoint = await client.webhookEndpoint.findUnique({
    where: { merchantId },
    select: { merchantId: true },
  });
  if (!endpoint) return;
  await client.webhookDelivery.createMany({
    data: {
      id: newEventId(),
      merchantId,
      paymentId: payment.id,
      type,
      maxAttempts: RETRY_AFTER_MS.length + 1,
      nextAttemptAt: new Date(),
    },
    skipDuplicates: true,
  });
}
