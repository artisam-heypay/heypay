import { route, json } from "@/lib/http";
import { badRequest } from "@/lib/errors";
import { LOGO_MAX_BYTES, LOGO_TOO_BIG } from "@/lib/shop-logo";
import { assertSameOrigin } from "@/server/auth/csrf";
import { requireRole } from "@/server/auth/sessions";
import { rateLimit } from "@/server/auth/rate-limit";
import { audit } from "@/server/auth/audit";
import { captureUserEvent } from "@/server/observability/analytics";
import { saveLogo } from "@/server/merchant/logo";
import {
  getMerchantForUser,
  merchantSetupState,
  serializeMerchant,
} from "@/server/merchant/service";

/** Saves the picture in the form's `logo` field as the shop's logo. */
export const POST = route(async (req) => {
  assertSameOrigin(req);
  const user = await requireRole("MERCHANT");
  await rateLimit(`merchant-logo:user:${user.id}`, { limit: 10, windowSec: 60 });
  const { id } = await getMerchantForUser(user.id);

  const form = await req.formData().catch(() => null);
  const file = form?.get("logo");
  if (!(file instanceof File)) throw badRequest("Choose a picture to upload.");
  if (file.size > LOGO_MAX_BYTES) throw badRequest(LOGO_TOO_BIG);

  const merchant = await saveLogo(id, new Uint8Array(await file.arrayBuffer()));
  await audit({ actorId: user.id, action: "merchant.update", target: merchant.id });
  captureUserEvent("merchant_profile_updated", user, {
    merchant_id: merchant.id,
    changed_business_name: false,
    changed_location: false,
    changed_logo: true,
  });
  return json({ merchant: serializeMerchant(merchant), setup: merchantSetupState(merchant) });
});
