import { z } from "zod";
import { NextResponse } from "next/server";
import { route, parseBody } from "@/lib/http";
import { AppError, unauthorized } from "@/lib/errors";
import { db } from "@/server/db";
import { clientIp } from "@/lib/net";
import { requireUser, createSession, signedInRecently } from "@/server/auth/sessions";
import { verifyPassword, hashPassword } from "@/server/auth/password";
import { assertSameOrigin } from "@/server/auth/csrf";
import { rateLimit } from "@/server/auth/rate-limit";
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
  await rateLimit(`password:user:${sessionUser.id}`, { limit: 5, windowSec: 900 });

  const { currentPassword, newPassword } = await parseBody(req, passwordSchema);

  const user = await db.user.findUniqueOrThrow({ where: { id: sessionUser.id } });
  if (user.passwordHash) {
    if (!(await verifyPassword(user.passwordHash, currentPassword ?? ""))) {
      throw unauthorized("Current password is incorrect");
    }
  } else if (!(await signedInRecently())) {
    // See PasswordProof (server/auth/password-proof.ts), which the settings page asks.
    throw new AppError(
      "CONFIRM_WITH_GOOGLE",
      "For your safety, confirm it's you with Google first. Then set your password within 10 minutes.",
      403,
    );
  }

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
