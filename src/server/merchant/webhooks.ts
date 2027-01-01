// src/server/merchant/webhooks.ts
//
// What a merchant can do with their webhook in Settings: where events go, the
// secret that signs them, a test event, and the log of what was sent. The secret
// is returned once, when it is made; it is kept encrypted to sign with.
import "server-only";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Prisma, WebhookDeliveryStatus } from "@/generated/prisma/client";
import { badRequest, conflict, notFound } from "@/lib/errors";
import { rateLimit } from "@/server/auth/rate-limit";
import { encryptSecret } from "@/server/crypto/envelope";
import { db } from "@/server/db";
import { captureException } from "@/server/observability/error-tracking";
import { enqueueWebhookDelivery } from "@/server/queue/queues";
import { newEventId } from "@/server/webhooks/outbox";
import { EVENT_NAMES, type WebhookEventName } from "@/server/webhooks/payload";
import { parseWebhookUrl, WebhookUrlError } from "@/server/webhooks/send";

/** Test events and retries one merchant may ask for in a minute. */
const RATE = { limit: 10, windowSec: 60 };
const NO_ADDRESS = "Save a web address first.";

export type WebhookEndpointDto = {
  url: string;
  /** The secret as it can be shown again: its prefix and last four characters. */
  maskedSecret: string;
};
export type WebhookDeliveryDto = {
  id: string;
  type: WebhookEventName;
  /** What it is about, as the merchant knows it: "Order 1042" or "Payment TXN-...". */
  about: string | null;
  status: WebhookDeliveryStatus;
  attemptCount: number;
  /** How the last attempt went; both null before the first one ends. */
  statusCode: number | null;
  error: string | null;
  nextAttemptAt: string | null;
  createdAt: string;
  /** The JSON sent, or null while nothing was sent yet. */
  body: string | null;
};
export type WebhookDeliveryPage = { items: WebhookDeliveryDto[]; nextCursor: string | null };

const toEndpointDto = (e: { url: string; secretLast4: string }): WebhookEndpointDto => ({
  url: e.url,
  maskedSecret: `whsec_••••${e.secretLast4}`,
});

function newSecret() {
  const secret = `whsec_${randomBytes(24).toString("hex")}`;
  return { secret, data: { secretEnc: encryptSecret(secret), secretLast4: secret.slice(-4) } };
}

export async function getWebhookEndpoint(merchantId: string): Promise<WebhookEndpointDto | null> {
  const endpoint = await db.webhookEndpoint.findUnique({ where: { merchantId } });
  return endpoint && toEndpointDto(endpoint);
}

export const webhookUrlSchema = z.object({
  url: z.string().trim().max(2048),
});

/** Saves where events go. The first save also makes the secret, and returns it. */
export async function saveWebhookUrl(
  merchantId: string,
  raw: string,
): Promise<{ endpoint: WebhookEndpointDto; secret: string | null }> {
  let url: string;
  try {
    url = parseWebhookUrl(raw).href;
  } catch (err) {
    if (err instanceof WebhookUrlError) throw badRequest(err.message);
    throw err;
  }
  const { secret, data } = newSecret();
  const made = await db.webhookEndpoint.createMany({
    data: { merchantId, url, ...data },
    skipDuplicates: true,
  });
  if (made.count > 0) return { endpoint: toEndpointDto({ url, ...data }), secret };
  const saved = await db.webhookEndpoint.update({ where: { merchantId }, data: { url } });
  return { endpoint: toEndpointDto(saved), secret: null };
}

/** Stops sending. Events still waiting fail now, so that no later address gets them. */
export async function removeWebhook(merchantId: string): Promise<void> {
  await db.$transaction([
    db.webhookEndpoint.deleteMany({ where: { merchantId } }),
    db.webhookDelivery.updateMany({
      where: { merchantId, status: "PENDING" },
      data: { status: "FAILED", nextAttemptAt: null },
    }),
  ]);
}

/** Replaces the secret. The old one signs nothing from here on. */
export async function rotateWebhookSecret(
  merchantId: string,
): Promise<{ endpoint: WebhookEndpointDto; secret: string }> {
  const { secret, data } = newSecret();
  const [saved] = await db.webhookEndpoint.updateManyAndReturn({ where: { merchantId }, data });
  if (!saved) throw notFound(NO_ADDRESS);
  return { endpoint: toEndpointDto(saved), secret };
}

const WITH_LAST_ATTEMPT = {
  payment: { select: { reference: true, checkout: { select: { orderRef: true } } } },
  attempts: { orderBy: { number: "desc" }, take: 1 },
} satisfies Prisma.WebhookDeliveryInclude;

function aboutOf(
  payment: { reference: string; checkout: { orderRef: string } | null } | null,
): string | null {
  if (!payment) return null;
  return payment.checkout ? `Order ${payment.checkout.orderRef}` : `Payment ${payment.reference}`;
}

const toDeliveryDto = (
  d: Prisma.WebhookDeliveryGetPayload<{ include: typeof WITH_LAST_ATTEMPT }>,
): WebhookDeliveryDto => ({
  id: d.id,
  type: EVENT_NAMES[d.type],
  about: aboutOf(d.payment),
  status: d.status,
  attemptCount: d.attemptCount,
  statusCode: d.attempts[0]?.statusCode ?? null,
  error: d.attempts[0]?.error ?? null,
  nextAttemptAt: d.nextAttemptAt?.toISOString() ?? null,
  createdAt: d.createdAt.toISOString(),
  body: d.body,
});

export const webhookDeliveriesQuery = z.object({
  cursor: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(10),
});

/** The merchant's events, newest first. */
export async function listWebhookDeliveries(
  merchantId: string,
  q: z.infer<typeof webhookDeliveriesQuery>,
): Promise<WebhookDeliveryPage> {
  const rows = await db.webhookDelivery.findMany({
    where: { merchantId },
    include: WITH_LAST_ATTEMPT,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    take: q.limit + 1,
  });
  const page = rows.slice(0, q.limit);
  return {
    items: page.map(toDeliveryDto),
    nextCursor: rows.length > q.limit ? page[page.length - 1]!.id : null,
  };
}

/** Both kinds of event a merchant can ask for need somewhere to go, and are few a minute. */
async function assertMaySend(merchantId: string): Promise<void> {
  if (!(await getWebhookEndpoint(merchantId))) throw conflict(NO_ADDRESS);
  await rateLimit(`webhook-send:${merchantId}`, RATE);
}

/** Sends an event now rather than at the next sweep, which finds it if this fails. */
async function sendNow(d: { id: string; attemptCount: number }): Promise<void> {
  try {
    await enqueueWebhookDelivery(d);
  } catch (err) {
    captureException(err, { source: "webhook", deliveryId: d.id });
  }
}

/** A test event is tried once: the merchant is watching, and can press the button again. */
export async function sendTestEvent(merchantId: string): Promise<WebhookDeliveryDto> {
  await assertMaySend(merchantId);
  const delivery = await db.webhookDelivery.create({
    data: {
      id: newEventId(),
      merchantId,
      type: "TEST",
      maxAttempts: 1,
      nextAttemptAt: new Date(),
    },
    include: WITH_LAST_ATTEMPT,
  });
  await sendNow(delivery);
  return toDeliveryDto(delivery);
}

/** One more attempt for an event that was given up on. Another merchant's reads as missing. */
export async function retryWebhookDelivery(
  merchantId: string,
  id: string,
): Promise<WebhookDeliveryDto> {
  const failed = await db.webhookDelivery.findFirst({
    where: { id, merchantId },
    include: WITH_LAST_ATTEMPT,
  });
  if (!failed) throw notFound("Event not found.");
  if (failed.status !== "FAILED") throw conflict("Only a failed event can be sent again.");
  await assertMaySend(merchantId);
  const again = {
    status: "PENDING",
    maxAttempts: failed.attemptCount + 1,
    nextAttemptAt: new Date(),
  } as const;
  const { count } = await db.webhookDelivery.updateMany({
    where: { id, status: "FAILED", attemptCount: failed.attemptCount },
    data: again,
  });
  if (count === 0) throw conflict("This event is already being sent again.");
  await sendNow(failed);
  return toDeliveryDto({ ...failed, ...again });
}
