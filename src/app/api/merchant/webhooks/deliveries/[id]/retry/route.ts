import { route, json } from "@/lib/http";
import { assertSameOrigin } from "@/server/auth/csrf";
import { requireRole } from "@/server/auth/sessions";
import { audit } from "@/server/auth/audit";
import { assertNotSuspended } from "@/server/merchant/review";
import { getMerchantForUser } from "@/server/merchant/service";
import { retryWebhookDelivery } from "@/server/merchant/webhooks";

export const POST = route(async (req, ctx) => {
  assertSameOrigin(req);
  const user = await requireRole("MERCHANT");
  const merchant = await getMerchantForUser(user.id);
  assertNotSuspended(merchant);
  const delivery = await retryWebhookDelivery(merchant.id, ctx.params.id!);
  await audit({ actorId: user.id, action: "merchant.webhook.retry", target: delivery.id });
  return json({ delivery });
});
