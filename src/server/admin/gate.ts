import "server-only";
import { AppError, forbidden } from "@/lib/errors";
import { SIGN_IN_AGAIN } from "@/lib/auth-notices";
import { requireRole, signedInRecently, type SessionUser } from "@/server/auth/sessions";
import { prisma } from "@/server/db";

// AGENT §5: in production the seeded admin must change their password before using the console.
// Derived from AuditLog (no schema change). Disabled outside production.
export async function adminMustChangePassword(userId: string): Promise<boolean> {
  if (process.env.NODE_ENV !== "production") return false;
  const changed = await prisma.auditLog.findFirst({
    where: { actorId: userId, action: "auth.password.change" },
    select: { id: true },
  });
  return changed === null;
}

/** The signed-in admin, for the admin API: refused until they have changed their password. */
export async function requireAdmin(): Promise<SessionUser> {
  const admin = await requireRole("ADMIN");
  if (await adminMustChangePassword(admin.id)) {
    throw forbidden("Change your password before using the admin console");
  }
  return admin;
}

/**
 * The same, for a change worth asking for the password again: one that lets
 * people in, or puts them out. A browser left signed in, or a copied session, is
 * then not enough to make it.
 */
export async function requireFreshAdmin(): Promise<SessionUser> {
  const admin = await requireAdmin();
  if (!(await signedInRecently())) {
    throw new AppError(SIGN_IN_AGAIN, "Sign in again to make this change.", 403);
  }
  return admin;
}
