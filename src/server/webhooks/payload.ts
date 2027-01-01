// src/server/webhooks/payload.ts
import "server-only";
import type { WebhookDelivery, WebhookEventType } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { getApiPayment } from "@/server/merchant/api-payments";
import { checkoutStanding } from "@/server/merchant/checkouts";

/** Each event as the merchant's server reads it. */
export const EVENT_NAMES = {
  PAYMENT_PAID: "payment.paid",
  PAYMENT_REFUNDED: "payment.refunded",
  PAYMENT_FAILED: "payment.failed",
  TEST: "webhook.test",
} as const satisfies Record<WebhookEventType, string>;
export type WebhookEventName = (typeof EVENT_NAMES)[WebhookEventType];

/** The JSON to send for an event: the payment is as the /v1 API returns it. */
export async function buildWebhookBody(
  d: Pick<WebhookDelivery, "id" | "type" | "merchantId" | "paymentId" | "createdAt">,
): Promise<string> {
  const event = { id: d.id, type: EVENT_NAMES[d.type], createdAt: d.createdAt.toISOString() };
  if (!d.paymentId) {
    const message = "This is a test event from HeyPay. No payment was made.";
    return JSON.stringify({ ...event, mode: "TEST", data: { message } });
  }
  const { checkoutId } = await db.payment.findUniqueOrThrow({
    where: { id: d.paymentId },
    select: { checkoutId: true },
  });
  const checkout = checkoutId ? await checkoutStanding(checkoutId) : null;
  const mode = checkout?.mode ?? "LIVE";
  const payment = await getApiPayment({ merchant: { id: d.merchantId }, mode }, d.paymentId);
  // A payment can fail while its order is still open for another try.
  const data = { payment, checkoutStatus: checkout?.status ?? null };
  return JSON.stringify({ ...event, mode, data });
}
