import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { clientIp } from "@/lib/net";
import { requireFreshAdmin } from "@/server/admin/gate";
import { deleteInvite } from "@/server/admin/invites";
import { assertSameOrigin } from "@/server/auth/csrf";
import { captureUserEvent } from "@/server/observability/analytics";

export const DELETE = route(async (req, ctx) => {
  assertSameOrigin(req);
  const admin = await requireFreshAdmin();
  await deleteInvite({ id: ctx.params.id!, actorId: admin.id, ip: clientIp(req) });
  captureUserEvent("admin_invite_deleted", admin);
  return new NextResponse(null, { status: 204 });
});
