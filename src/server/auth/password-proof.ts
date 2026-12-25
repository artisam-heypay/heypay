// src/server/auth/password-proof.ts
import "server-only";
import { db } from "@/server/db";
import { signedInRecently } from "./sessions";

/**
 * What someone still has to show before a new password is saved: the "password"
 * they have, a sign-in with "google", or "none" because they have just done that.
 *
 * An account made with Google has no password to ask for, so a recent sign-in
 * stands in for it. An old one is not enough: whoever finds a browser left
 * signed in, or copies its session, must not gain a way in that outlives it.
 * Google is the only way into such an account, so any sign-in of its own is one
 * with Google.
 */
export type PasswordProof = "password" | "google" | "none";

export async function passwordProof(userId: string): Promise<PasswordProof> {
  const { passwordHash } = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: { passwordHash: true },
  });
  if (passwordHash) return "password";
  return (await signedInRecently()) ? "none" : "google";
}
