import { route, json } from "@/lib/http";
import { assertSameOrigin } from "@/server/auth/csrf";
import { requireRole } from "@/server/auth/sessions";
import { audit } from "@/server/auth/audit";
import { assertNotSuspended } from "@/server/merchant/review";
import { getMerchantForUser } from "@/server/merchant/service";
import { sendTestEvent } from "@/server/merchant/webhooks";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const user = await requireRole("MERCHANT");
  const merchant = await getMerchantForUser(user.id);
  assertNotSuspended(merchant);
  const delivery = await sendTestEvent(merchant.id);
  await audit({ actorId: user.id, action: "merchant.webhook.test", target: delivery.id });
  return json({ delivery }, 201);
});
