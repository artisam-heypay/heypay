import { z } from "zod";
import { NextResponse } from "next/server";
import { route, parseBody } from "@/lib/http";
import { db } from "@/server/db";
import { clientIp } from "@/lib/net";
import { requireUser, createSession } from "@/server/auth/sessions";
import { hashPassword } from "@/server/auth/password";
import { assertSameOrigin } from "@/server/auth/csrf";
import { assertOwnerForPasswordChange } from "@/server/auth/password-proof";
import { audit } from "@/server/auth/audit";
import { captureUserEvent } from "@/server/observability/analytics";

const passwordSchema = z.object({
  // Left out by an account made with Google, which has none.
  currentPassword: z.string().max(200).optional(),
  newPassword: z.string().min(8).max(200),
});

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const sessionUser = await requireUser(); // re-auth: must be logged in
  const ip = clientIp(req);
  const { currentPassword, newPassword } = await parseBody(req, passwordSchema);
  const user = await assertOwnerForPasswordChange(sessionUser.id, currentPassword);

  const passwordHash = await hashPassword(newPassword);
  await db.user.update({ where: { id: user.id }, data: { passwordHash } });

  // Privilege change → rotate sessions: revoke all, then issue a fresh one for this device.
  await db.session.deleteMany({ where: { userId: user.id } });
  await createSession(user.id, { ip, userAgent: req.headers.get("user-agent") ?? undefined });
  await audit({
    actorId: user.id,
    action: "auth.password.change",
    target: user.id,
    metadata: { first: user.passwordHash === null },
    ip,
  });
  captureUserEvent("password_changed", user);

  return new NextResponse(null, { status: 204 });
});
