// src/app/api/webhooks/paymongo/route.ts
//
// PayMongo transfer and QR events.
//
// The event is only a nudge. It names a transfer; the settle job then asks
// PayMongo for that transfer's status and acts on the answer. The body's own
// status is never trusted, so a forged event can at most trigger a re-check of a
// payout already in flight. The settle job also polls, so a missed event only
// delays a payment.
import { z } from "zod";
import { PaymentStatus } from "@/generated/prisma/client";
import { route, json } from "@/lib/http";
import { badRequest } from "@/lib/errors";
import { prisma } from "@/server/db";
import { rateLimit } from "@/server/auth/rate-limit";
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

export const POST = route(async (req) => {
  await rateLimit("webhook:paymongo", { limit: 600, windowSec: 60 });

  const parsed = BodySchema.safeParse(await req.json().catch(() => null));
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
