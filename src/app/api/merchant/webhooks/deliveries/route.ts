import { route, json, parseQuery } from "@/lib/http";
import { requireRole } from "@/server/auth/sessions";
import { getMerchantForUser } from "@/server/merchant/service";
import { listWebhookDeliveries, webhookDeliveriesQuery } from "@/server/merchant/webhooks";

export const GET = route(async (req) => {
  const user = await requireRole("MERCHANT");
  const merchant = await getMerchantForUser(user.id);
  const q = parseQuery(req, webhookDeliveriesQuery);
  return json(await listWebhookDeliveries(merchant.id, q));
});
