// src/server/queue/jobs/deliver-webhook.ts
//
// Sends waiting events to merchants' servers. The delivery row holds what is due
// and when; a job only points at it. So a crash or a Redis outage delays an event
// but cannot lose it. One may arrive twice, always with the same event id.
import "server-only";
import type { WebhookDelivery } from "@/generated/prisma/client";
import { decryptSecret } from "@/server/crypto/envelope";
import { db } from "@/server/db";
import { captureException } from "@/server/observability/error-tracking";
import { enqueueWebhookDelivery, type DeliverWebhookJobData } from "@/server/queue/queues";
import { RETRY_AFTER_MS } from "@/server/webhooks/outbox";
import { buildWebhookBody } from "@/server/webhooks/payload";
import { postWebhook, type SendResult } from "@/server/webhooks/send";
import { signWebhook } from "@/server/webhooks/sign";

/** How long an attempt may go unheard of before another is made. */
const LEASE_MS = 60_000;
const MERCHANTS_PER_SWEEP = 50;
/**
 * A send takes at most 10 seconds and a sweep runs every 5, so the sweeps give one
 * merchant whose server hangs at most 9 places. Test events and retries, at most 10 a
 * minute, come on top.
 */
const PER_MERCHANT = 3;
/** Places for sends that run at once: more than one merchant can take. */
export const WEBHOOK_CONCURRENCY = 25;

/** Queues what is due, the longest waiting first, and a few for each merchant. */
export async function processWebhookSweepJob(now: Date = new Date()): Promise<void> {
  const due = { status: "PENDING", nextAttemptAt: { lte: now } } as const;
  const merchants = await db.webhookDelivery.groupBy({
    by: ["merchantId"],
    where: due,
    orderBy: { _min: { nextAttemptAt: "asc" } },
    take: MERCHANTS_PER_SWEEP,
  });
  for (const { merchantId } of merchants) {
    const deliveries = await db.webhookDelivery.findMany({
      where: { ...due, merchantId },
      orderBy: { nextAttemptAt: "asc" },
      take: PER_MERCHANT,
      select: { id: true, attemptCount: true },
    });
    for (const d of deliveries) await enqueueWebhookDelivery(d);
  }
}

/** Makes the attempt that is due, if no other run has taken it. */
export async function processDeliverWebhookJob(job: {
  data: DeliverWebhookJobData;
}): Promise<void> {
  const now = new Date();
  const [claimed] = await db.webhookDelivery.updateManyAndReturn({
    where: { id: job.data.deliveryId, status: "PENDING", nextAttemptAt: { lte: now } },
    data: {
      nextAttemptAt: new Date(now.getTime() + LEASE_MS),
      attemptCount: { increment: 1 },
    },
  });
  if (!claimed) return;

  const endpoint = await db.webhookEndpoint.findUnique({
    where: { merchantId: claimed.merchantId },
  });
  if (!endpoint) {
    await record(
      claimed,
      { statusCode: null, error: "No webhook address is set.", durationMs: 0 },
      true,
    );
    return;
  }
  await record(claimed, await attempt(claimed, endpoint));
}

async function attempt(
  d: WebhookDelivery,
  endpoint: { url: string; secretEnc: string },
): Promise<SendResult> {
  try {
    let { body } = d;
    if (body === null) {
      await db.webhookDelivery.updateMany({
        where: { id: d.id, body: null },
        data: { body: await buildWebhookBody(d) },
      });
      // Read back: an attempt that took this one for lost may have written it first,
      // and one event id must never carry two messages.
      ({ body } = await db.webhookDelivery.findUniqueOrThrow({ where: { id: d.id } }));
      if (body === null) throw new Error(`Event ${d.id} has no message`);
    }
    return await postWebhook(
      endpoint.url,
      {
        "Content-Type": "application/json",
        "User-Agent": "HeyPay-Webhooks/1",
        "X-HeyPay-Event-Id": d.id,
        "X-HeyPay-Signature": signWebhook(decryptSecret(endpoint.secretEnc), body),
      },
      body,
    );
  } catch (err) {
    captureException(err, { source: "webhook", deliveryId: d.id, paymentId: d.paymentId });
    return { statusCode: null, error: "HeyPay could not send this event.", durationMs: 0 };
  }
}

/** Writes down the attempt, and what happens to the event now. */
async function record(d: WebhookDelivery, result: SendResult, giveUp = false): Promise<void> {
  const now = new Date();
  const { statusCode } = result;
  const delivered = statusCode !== null && statusCode >= 200 && statusCode < 300;
  const retryAfter =
    giveUp || d.attemptCount >= d.maxAttempts ? undefined : RETRY_AFTER_MS[d.attemptCount - 1];
  await db.$transaction([
    db.webhookAttempt.create({ data: { deliveryId: d.id, number: d.attemptCount, ...result } }),
    // A failure heard of so late that another attempt has begun decides nothing.
    db.webhookDelivery.updateMany({
      where: {
        id: d.id,
        status: "PENDING",
        ...(delivered ? {} : { attemptCount: d.attemptCount }),
      },
      data: delivered
        ? { status: "DELIVERED", deliveredAt: now, nextAttemptAt: null }
        : retryAfter === undefined
          ? { status: "FAILED", nextAttemptAt: null }
          : { nextAttemptAt: new Date(now.getTime() + retryAfter) },
    }),
  ]);
}
