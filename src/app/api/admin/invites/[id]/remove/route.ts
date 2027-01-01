import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { clientIp } from "@/lib/net";
import { requireFreshAdmin } from "@/server/admin/gate";
import { removeInvite } from "@/server/admin/invites";
import { assertSameOrigin } from "@/server/auth/csrf";
import { captureUserEvent } from "@/server/observability/analytics";

export const POST = route(async (req, ctx) => {
  assertSameOrigin(req);
  const admin = await requireFreshAdmin();
  await removeInvite({ id: ctx.params.id!, actorId: admin.id, ip: clientIp(req) });
  captureUserEvent("admin_invite_removed", admin);
  return new NextResponse(null, { status: 204 });
});
