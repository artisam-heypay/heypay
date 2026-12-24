"use server";
import { z } from "zod";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { AppError } from "@/lib/errors";
import type { User } from "@/generated/prisma/client";
import { limitLoginAttempts, signInWithPassword } from "@/server/auth/login";
import { destroySession, getSessionUser } from "@/server/auth/sessions";
import { audit } from "@/server/auth/audit";
import {
  resendSignupCode,
  signupCodeSchema,
  signupSchema,
  startSignup,
  verifySignup,
} from "@/server/auth/signup";
import { captureUserEvent } from "@/server/observability/analytics";
import { afterSignInPath } from "@/server/auth/after-sign-in";

export type AuthState = {
  error?: string;
  notice?: string;
  /** The code could not be emailed, which trying again right away may not change. */
  emailFailed?: boolean;
  /** What was typed into a refused form, so it can be shown again. Never the password. */
  typed?: { email?: string; username?: string };
};

// `username` also takes the account's email (see findUserByLogin).
const loginSchema = z.object({
  username: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(200),
});

// The sign-up service refuses with an AppError whose message is written for
// the person signing up. Anything else is a fault and goes to the error page.
function refusal(err: unknown): AuthState {
  if (err instanceof AppError) {
    return { error: err.message, emailFailed: err.code === "EMAIL_NOT_SENT" };
  }
  throw err;
}

async function requestMeta() {
  const h = await headers();
  const ip =
    h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip")?.trim() || "unknown";
  return { ip, userAgent: h.get("user-agent") ?? undefined };
}

export async function loginAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const parsed = loginSchema.safeParse({
    username: formData.get("username"),
    password: formData.get("password"),
  });
  const typed = { username: String(formData.get("username") ?? "") };
  if (!parsed.success) return { error: "Enter your email or username, and your password.", typed };

  let user: User;
  try {
    const meta = await requestMeta();
    await limitLoginAttempts(meta.ip);
    user = await signInWithPassword(parsed.data, meta);
  } catch (err) {
    return { ...refusal(err), typed };
  }
  redirect(await afterSignInPath(user.role)); // throws NEXT_REDIRECT — must be outside try/catch
}

// Step one of email sign-up: emails a 6-digit code, then shows the page that asks for it.
export async function signupAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const parsed = signupSchema.safeParse({
    email: formData.get("email"),
    username: formData.get("username"),
    password: formData.get("password"),
    role: formData.get("role"),
  });
  const typed = {
    email: String(formData.get("email") ?? ""),
    username: String(formData.get("username") ?? ""),
  };
  if (!parsed.success)
    return {
      error: parsed.error.issues[0]?.message ?? "Check your details and try again.",
      typed,
    };

  try {
    await startSignup(parsed.data, await requestMeta());
  } catch (err) {
    return { ...refusal(err), typed };
  }
  redirect("/signup/verify"); // throws NEXT_REDIRECT — must be outside try/catch
}

// Step two: the emailed code creates the account and signs it in.
export async function verifySignupAction(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const parsed = signupCodeSchema.safeParse({ code: formData.get("code") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Enter the code." };

  let user;
  try {
    user = await verifySignup(parsed.data.code, await requestMeta());
  } catch (err) {
    return refusal(err);
  }
  redirect(await afterSignInPath(user.role));
}

export async function resendSignupCodeAction(): Promise<AuthState> {
  try {
    await resendSignupCode(await requestMeta());
  } catch (err) {
    return refusal(err);
  }
  return { notice: "We sent a new code. The earlier one no longer works." };
}

export async function logoutAction(): Promise<void> {
  const user = await getSessionUser();
  await destroySession();
  if (user) {
    const { ip } = await requestMeta();
    await audit({ actorId: user.id, action: "auth.logout", target: user.id, ip });
    captureUserEvent("user_logged_out", user);
  }
  redirect("/login");
}
