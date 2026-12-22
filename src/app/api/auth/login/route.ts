import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { clientIp } from "@/lib/net";
import { limitLoginAttempts, signInWithPassword } from "@/server/auth/login";
import { assertSameOrigin } from "@/server/auth/csrf";

// `username` also takes the account's email: accounts made by email or Google
// sign-up are known by their address, older and scripted ones by username.
const loginSchema = z.object({
  username: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(200),
});

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const ip = clientIp(req);
  await limitLoginAttempts(ip);
  const user = await signInWithPassword(await parseBody(req, loginSchema), {
    ip,
    userAgent: req.headers.get("user-agent") ?? undefined,
  });
  return json({ user: { id: user.id, username: user.username, role: user.role } });
});
