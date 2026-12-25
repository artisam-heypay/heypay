import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { requireAdmin } from "@/server/admin/gate";
import { assertSameOrigin } from "@/server/auth/csrf";
import { setUserActive, setUserRole } from "@/server/admin/users";
import { captureUserEvent } from "@/server/observability/analytics";

/** One change at a time. Nobody can be made an admin here. */
const bodySchema = z.union([
  z.strictObject({ isActive: z.boolean() }),
  z.strictObject({ role: z.enum(["PAYER", "MERCHANT"]) }),
]);

export const PATCH = route(async (req, ctx) => {
  assertSameOrigin(req);
  const admin = await requireAdmin();
  const change = await parseBody(req, bodySchema);
  const id = ctx.params.id;
  if (!id) throw new Error("Missing id");
  const by = { id, actorId: admin.id, ip: req.headers.get("x-forwarded-for") ?? undefined };
  if ("role" in change) {
    const user = await setUserRole({ ...by, role: change.role });
    captureUserEvent("admin_user_role_changed", admin, {
      target_user_id: id,
      target_role: user.role,
    });
    return json({ ...user, createdAt: user.createdAt.toISOString() });
  }
  const user = await setUserActive({ ...by, isActive: change.isActive });
  captureUserEvent("admin_user_status_changed", admin, {
    target_user_id: id,
    target_role: user.role,
    is_active: change.isActive,
  });
  return json({ ...user, createdAt: user.createdAt.toISOString() });
});
