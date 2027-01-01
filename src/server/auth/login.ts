// src/server/auth/login.ts
//
// Password sign-in. The login form and the login API both go through here, so
// neither can be used to get round the other's limits.
import "server-only";
import type { User } from "@/generated/prisma/client";
import { PILOT_NOT_INVITED } from "@/lib/auth-notices";
import { forbidden, tooManyRequests, unauthorized } from "@/lib/errors";
import { redis } from "@/server/redis";
import { captureUserEvent } from "@/server/observability/analytics";
import { syncAnalyticsPerson } from "@/server/observability/analytics-person";
import { findUserByLogin, normalizeEmail } from "./accounts";
import { audit } from "./audit";
import { DUMMY_PASSWORD_HASH, verifyPassword } from "./password";
import { pilotLetsIn } from "./pilot";
import { rateLimit, refundRateLimit } from "./rate-limit";
import { createSession } from "./sessions";

const LOCK_SEC = 900; // 15 min backoff
/** Wrong passwords for one account before it is locked for the address they came from. */
const MAX_FAILS = 5;
/**
 * And before it is locked for everyone. Far higher, since anyone who knows a
 * username can cause it: it only has to stop guesses spread over many addresses.
 */
const MAX_FAILS_ANYWHERE = 100;

const addressKey = (ip: string) => `login:ip:${ip}`;

/**
 * Every password attempt counts here, before anything else about it is looked
 * at. A right password is given back (signInWithPassword), so many people can
 * sign in from one Wi-Fi and only wrong guesses run out.
 */
export function limitLoginAttempts(ip: string): Promise<void> {
  return rateLimit(addressKey(ip), { limit: 20, windowSec: 900 });
}

/** Checks the password and opens a session. Throws an AppError whose message is for the person. */
export async function signInWithPassword(
  input: { username: string; password: string },
  meta: { ip: string; userAgent?: string },
): Promise<User> {
  const { password } = input;
  const { ip } = meta;
  const username = input.username.includes("@") ? normalizeEmail(input.username) : input.username;
  const user = await findUserByLogin(username);
  // Counted per account, which has both a username and an email to sign in with.
  const account = user?.id ?? username;

  const counters = [
    { key: `${account}:${ip}`, max: MAX_FAILS },
    { key: account, max: MAX_FAILS_ANYWHERE },
  ];
  if ((await Promise.all(counters.map((c) => redis.get(`lockout:${c.key}`)))).some(Boolean)) {
    throw tooManyRequests("Account temporarily locked. Try again later.");
  }

  // Always run a verify (against a dummy hash for unknown users, and for
  // Google-only accounts, which have no password) to equalize timing.
  const ok =
    !!user?.passwordHash && user.isActive && (await verifyPassword(user.passwordHash, password));
  if (!user?.passwordHash) await verifyPassword(DUMMY_PASSWORD_HASH, password);

  if (!ok) {
    let locked = false;
    for (const { key, max } of counters) {
      const fails = await redis.incr(`fails:${key}`);
      await redis.expire(`fails:${key}`, LOCK_SEC);
      if (fails < max) continue;
      await redis.set(`lockout:${key}`, "1", "EX", LOCK_SEC);
      locked = true;
    }
    await audit({ actorId: user?.id ?? null, action: "auth.login.failed", target: username, ip });
    if (user)
      captureUserEvent("user_login_failed", user, {
        active: user.isActive,
        locked,
      });
    throw unauthorized("Invalid email, username or password");
  }

  for (const { key } of counters) await redis.del(`fails:${key}`);
  await rateLimit(`login:user:${user.id}`, { limit: 20, windowSec: 900 });
  await refundRateLimit(addressKey(ip));
  // Only once the password is right, so this never tells a stranger who has an account.
  if (!(await pilotLetsIn(user))) throw forbidden(PILOT_NOT_INVITED);
  await createSession(user.id, meta);
  await audit({ actorId: user.id, action: "auth.login", target: user.id, ip });
  captureUserEvent("user_logged_in", user);
  syncAnalyticsPerson(user);
  return user;
}
