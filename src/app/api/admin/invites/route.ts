import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { MAX_INVITES } from "@/lib/invites";
import { clientIp } from "@/lib/net";
import { emailSchema } from "@/lib/schemas/email";
import { requireAdmin, requireFreshAdmin } from "@/server/admin/gate";
import { inviteEmails, listInvites } from "@/server/admin/invites";
import { assertSameOrigin } from "@/server/auth/csrf";
import { captureUserEvent } from "@/server/observability/analytics";

const bodySchema = z.strictObject({
  emails: z.array(emailSchema).min(1).max(MAX_INVITES),
  note: z.string().trim().max(100).optional(),
});

export const GET = route(async () => {
  await requireAdmin();
  return json({ items: await listInvites() });
});

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const admin = await requireFreshAdmin();
  const body = await parseBody(req, bodySchema);
  const result = await inviteEmails({ ...body, actorId: admin.id, ip: clientIp(req) });
  // Counts only: an address never goes to analytics.
  captureUserEvent("admin_invites_added", admin, { count: result.invited.length });
  return json(result);
});
