// src/app/api/webhooks/paymongo/route.ts
//
// PayMongo transfer and QR events.
//
// An event must carry PayMongo's signature (rails/paymongo-webhook.ts); any other
// is refused with 401. Even then the event is only a nudge. It names a transfer;
// the settle job then asks PayMongo for that transfer's status and acts on the
// answer. The body's own status is never trusted. The settle job also polls, so
// a missed event only delays a payment.
import { z } from "zod";
import { PaymentStatus } from "@/generated/prisma/client";
import { route, json } from "@/lib/http";
import { badRequest, unauthorized } from "@/lib/errors";
import { prisma } from "@/server/db";
import { rateLimit } from "@/server/auth/rate-limit";
import { paymongoSignatureValid } from "@/server/rails/paymongo-webhook";
import { enqueueSettle } from "@/server/queue/queues";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BodySchema = z.object({
  data: z.object({
    attributes: z.object({
      type: z.string().min(1),
      data: z.object({
        id: z.string().optional(),
        attributes: z.record(z.string(), z.unknown()).optional(),
      }),
    }),
  }),
});

const handled = (event: string): boolean =>
  event.startsWith("transfer.outward.") || event.startsWith("qr.");

/** The ids an event may name its transfer by. */
function transferIds(resource: z.infer<typeof BodySchema>["data"]["attributes"]["data"]): string[] {
  const named = [resource.id, resource.attributes?.transfer_id, resource.attributes?.id];
  return named.filter((id): id is string => typeof id === "string" && id.length > 0);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export const POST = route(async (req) => {
  // Checked over the body exactly as sent, and before the rate limit, so forged
  // events cannot use up the room PayMongo's own need.
  const rawBody = await req.text();
  if (!paymongoSignatureValid(rawBody, req.headers.get("paymongo-signature"))) {
    throw unauthorized("Invalid webhook signature");
  }
  await rateLimit("webhook:paymongo", { limit: 600, windowSec: 60 });

  const parsed = BodySchema.safeParse(parseJson(rawBody));
  if (!parsed.success) throw badRequest("Malformed webhook payload");

  const { type, data: resource } = parsed.data.data.attributes;
  if (!handled(type)) return json({ ok: true, ignored: true });

  const payment = await prisma.payment.findFirst({
    where: { payoutRef: { in: transferIds(resource) }, status: PaymentStatus.PAYOUT_SUBMITTED },
    select: { id: true },
  });
  if (payment) await enqueueSettle(payment.id);
  return json({ ok: true, ...(payment ? {} : { unmatched: true }) });
});
