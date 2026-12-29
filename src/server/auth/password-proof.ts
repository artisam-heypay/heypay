// src/server/auth/password-proof.ts
import "server-only";
import { AppError, unauthorized } from "@/lib/errors";
import { verifyPassword } from "./password";
import { rateLimit, refundRateLimit } from "./rate-limit";
import { db } from "@/server/db";
import { signedInRecently } from "./sessions";

/**
 * What someone still has to show before changing a password or sending money: the "password"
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
  return proofFor(passwordHash);
}

async function proofFor(passwordHash: string | null): Promise<PasswordProof> {
  if (passwordHash) return "password";
  return (await signedInRecently()) ? "none" : "google";
}

async function assertOwner(
  userId: string,
  password: string | undefined,
  action: "send" | "change",
) {
  const bucket = `password:user:${userId}`;
  const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
  // Keep the settings limit on password changes. Sends have their own limit
  // and share only the budget for incorrect guesses.
  if (action === "change" || user.passwordHash) {
    await rateLimit(bucket, { limit: 5, windowSec: 900 });
  }
  const proof = await proofFor(user.passwordHash);
  if (user.passwordHash) {
    if (!(await verifyPassword(user.passwordHash, password ?? ""))) {
      if (action === "send")
        throw new AppError("WRONG_PASSWORD", "That password is incorrect.", 401);
      throw unauthorized("Current password is incorrect");
    }
    if (action === "send") await refundRateLimit(bucket);
  } else if (proof === "google") {
    throw new AppError(
      "CONFIRM_WITH_GOOGLE",
      action === "send"
        ? "For your safety, confirm it's you with Google before sending."
        : "For your safety, confirm it's you with Google first. Then set your password within 10 minutes.",
      403,
    );
  }
  return user;
}

export async function assertOwnerForSend(
  userId: string,
  password: string | undefined,
): Promise<void> {
  await assertOwner(userId, password, "send");
}

export function assertOwnerForPasswordChange(userId: string, password: string | undefined) {
  return assertOwner(userId, password, "change");
}
