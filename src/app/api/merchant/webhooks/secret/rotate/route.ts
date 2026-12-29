import { route, json } from "@/lib/http";
import { assertSameOrigin } from "@/server/auth/csrf";
import { requireRole } from "@/server/auth/sessions";
import { audit } from "@/server/auth/audit";
import { assertNotSuspended } from "@/server/merchant/review";
import { getMerchantForUser } from "@/server/merchant/service";
import { rotateWebhookSecret } from "@/server/merchant/webhooks";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const user = await requireRole("MERCHANT");
  const merchant = await getMerchantForUser(user.id);
  assertNotSuspended(merchant);
  const rotated = await rotateWebhookSecret(merchant.id);
  await audit({ actorId: user.id, action: "merchant.webhook.rotate_secret", target: merchant.id });
  return json(rotated, 201);
});
