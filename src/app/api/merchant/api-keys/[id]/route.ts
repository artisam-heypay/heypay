import { route, json } from "@/lib/http";
import { assertSameOrigin } from "@/server/auth/csrf";
import { requireRole } from "@/server/auth/sessions";
import { audit } from "@/server/auth/audit";
import { revokeApiKey } from "@/server/merchant/api-keys";
import { getMerchantForUser } from "@/server/merchant/service";

export const DELETE = route(async (req, ctx) => {
  assertSameOrigin(req);
  const user = await requireRole("MERCHANT");
  const merchant = await getMerchantForUser(user.id);
  const id = ctx.params.id!;
  await revokeApiKey(merchant.id, id);
  await audit({ actorId: user.id, action: "merchant.api_key.revoke", target: id });
  return json({ ok: true });
});
