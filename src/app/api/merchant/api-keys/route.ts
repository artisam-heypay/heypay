import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { assertSameOrigin } from "@/server/auth/csrf";
import { requireRole } from "@/server/auth/sessions";
import { audit } from "@/server/auth/audit";
import { createApiKey, listApiKeys } from "@/server/merchant/api-keys";
import { assertNotSuspended } from "@/server/merchant/review";
import { getMerchantForUser } from "@/server/merchant/service";

const createSchema = z.object({ mode: z.enum(["TEST", "LIVE"]) });

export const GET = route(async () => {
  const user = await requireRole("MERCHANT");
  const merchant = await getMerchantForUser(user.id);
  return json({ keys: await listApiKeys(merchant.id) });
});

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const user = await requireRole("MERCHANT");
  const merchant = await getMerchantForUser(user.id);
  assertNotSuspended(merchant);
  const { mode } = await parseBody(req, createSchema);
  const created = await createApiKey(merchant.id, mode);
  await audit({
    actorId: user.id,
    action: "merchant.api_key.create",
    target: created.id,
    metadata: { mode },
  });
  return json({ key: created }, 201);
});
