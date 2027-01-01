import { route, json, parseBody, parseQuery } from "@/lib/http";
import { assertSameOrigin } from "@/server/auth/csrf";
import { requireRole } from "@/server/auth/sessions";
import { audit } from "@/server/auth/audit";
import { assertNotSuspended } from "@/server/merchant/review";
import { getMerchantForUser } from "@/server/merchant/service";
import {
  getWebhookEndpoint,
  listWebhookDeliveries,
  removeWebhook,
  saveWebhookUrl,
  webhookDeliveriesQuery,
  webhookUrlSchema,
} from "@/server/merchant/webhooks";

export const GET = route(async (req) => {
  const user = await requireRole("MERCHANT");
  const merchant = await getMerchantForUser(user.id);
  const [endpoint, deliveries] = await Promise.all([
    getWebhookEndpoint(merchant.id),
    listWebhookDeliveries(merchant.id, parseQuery(req, webhookDeliveriesQuery)),
  ]);
  return json({ endpoint, deliveries });
});

export const PUT = route(async (req) => {
  assertSameOrigin(req);
  const user = await requireRole("MERCHANT");
  const merchant = await getMerchantForUser(user.id);
  assertNotSuspended(merchant);
  const { url } = await parseBody(req, webhookUrlSchema);
  const saved = await saveWebhookUrl(merchant.id, url);
  await audit({
    actorId: user.id,
    action: "merchant.webhook.save",
    target: merchant.id,
    // The host only: the rest of an address can hold a token.
    metadata: { host: new URL(saved.endpoint.url).host, newSecret: saved.secret !== null },
  });
  return json(saved);
});

export const DELETE = route(async (req) => {
  assertSameOrigin(req);
  const user = await requireRole("MERCHANT");
  const merchant = await getMerchantForUser(user.id);
  await removeWebhook(merchant.id);
  await audit({ actorId: user.id, action: "merchant.webhook.remove", target: merchant.id });
  return json({ ok: true });
});
