import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { requireAdmin } from "@/server/admin/gate";
import { assertSameOrigin } from "@/server/auth/csrf";
import { resolveHeldPayment } from "@/server/admin/payments";
import { captureUserEvent } from "@/server/observability/analytics";

const resolveSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("paid"),
    payoutRef: z.string().trim().min(1).max(100).optional(),
    paidPhp: z
      .string()
      .trim()
      .regex(/^\d{1,9}(\.\d{1,2})?$/, "Enter an amount in pesos, such as 95.00")
      .refine((v) => Number(v) > 0, "Enter an amount above zero")
      .optional(),
  }),
  z.object({ outcome: z.literal("not_paid"), checkedAtRail: z.boolean().optional() }),
]);

export const POST = route(async (req, ctx) => {
  assertSameOrigin(req);
  const admin = await requireAdmin();
  const id = ctx.params.id;
  if (!id) throw new Error("Missing id");
  const answer = await parseBody(req, resolveSchema);
  const ip = req.headers.get("x-forwarded-for") ?? undefined;
  const result = await resolveHeldPayment({ id, actorId: admin.id, answer, ip });
  captureUserEvent("admin_payment_resolved", admin, { payment_id: id, outcome: answer.outcome });
  return json(result);
});
