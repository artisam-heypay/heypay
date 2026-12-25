import { route, json } from "@/lib/http";
import { assertSameOrigin } from "@/server/auth/csrf";
import { requireRole } from "@/server/auth/sessions";
import { audit } from "@/server/auth/audit";
import { rotateApiKey } from "@/server/merchant/api-keys";
import { assertNotSuspended } from "@/server/merchant/review";
import { getMerchantForUser } from "@/server/merchant/service";

export const POST = route(async (req, ctx) => {
  assertSameOrigin(req);
  const user = await requireRole("MERCHANT");
  const merchant = await getMerchantForUser(user.id);
  assertNotSuspended(merchant);
  const id = ctx.params.id!;
  const created = await rotateApiKey(merchant.id, id);
  await audit({
    actorId: user.id,
    action: "merchant.api_key.rotate",
    target: created.id,
    metadata: { replaced: id, mode: created.mode },
  });
  return json({ key: created }, 201);
});
