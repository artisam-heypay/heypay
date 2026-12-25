import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { requireAdmin } from "@/server/admin/gate";
import { assertSameOrigin } from "@/server/auth/csrf";
import { MerchantStatus } from "@/generated/prisma/client";
import { setMerchantStatus } from "@/server/admin/merchants";
import { captureUserEvent } from "@/server/observability/analytics";

const bodySchema = z
  .object({
    status: z.nativeEnum(MerchantStatus),
    seenAt: z.coerce.date().optional(),
  })
  .refine((b) => b.status !== "ACTIVE" || b.seenAt, {
    path: ["seenAt"],
    message: "Reload the page and check the merchant again",
  });

export const PATCH = route(async (req, ctx) => {
  assertSameOrigin(req);
  const admin = await requireAdmin();
  const { status, seenAt } = await parseBody(req, bodySchema);
  const id = ctx.params.id;
  if (!id) throw new Error("Missing id");
  const ip = req.headers.get("x-forwarded-for") ?? undefined;
  const merchant = await setMerchantStatus({ id, status, actorId: admin.id, seenAt, ip });
  captureUserEvent("admin_merchant_status_changed", admin, { merchant_id: id, status });
  return json(merchant);
});
