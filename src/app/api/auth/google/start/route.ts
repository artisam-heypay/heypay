// GET /api/auth/google/start[?role=PAYER|MERCHANT | ?confirm=1]
//
// Sends the browser to Google's account chooser. The sign-up page passes the
// role the person picked; the sign-in page passes none. `confirm` is for someone
// already signed in, who has to show it's them again. Reached by a plain link
// rather than a form, because the CSP's `form-action 'self'` would block a form
// that ends up at accounts.google.com.
import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { passwordPage } from "@/lib/auth-redirect";
import { clientIp } from "@/lib/net";
import { rateLimit } from "@/server/auth/rate-limit";
import { getSessionUser } from "@/server/auth/sessions";
import {
  flowErrorPath,
  googleAuthUrl,
  googleConfig,
  newOAuthFlow,
  OAUTH_COOKIE,
  OAUTH_COOKIE_PATH,
  OAUTH_COOKIE_TTL_SEC,
} from "@/server/auth/google";

const seeOther = (location: string) =>
  new NextResponse(null, { status: 303, headers: { location } });

export async function GET(req: NextRequest): Promise<NextResponse> {
  const roleParam = req.nextUrl.searchParams.get("role");
  const role = roleParam === "PAYER" || roleParam === "MERCHANT" ? roleParam : null;
  const me = req.nextUrl.searchParams.has("confirm") ? await getSessionUser() : null;
  const send = me?.role === "PAYER" && req.nextUrl.searchParams.get("returnTo") === "/payer/send";
  const flow = newOAuthFlow(role, send ? "/payer/send" : me && passwordPage(me.role));

  const config = googleConfig();
  if (!config) return seeOther(flowErrorPath(flow, "google_unavailable"));
  try {
    // Google checks the person; this only stops a flood, so a crowd on one Wi-Fi fits under it.
    await rateLimit(`google:ip:${clientIp(req)}`, { limit: 100, windowSec: 900 });
  } catch {
    return seeOther(flowErrorPath(flow, "too_many_attempts"));
  }

  // Lax, so the cookie comes back on the top-level redirect from Google.
  (await cookies()).set(OAUTH_COOKIE, JSON.stringify(flow), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: OAUTH_COOKIE_PATH,
    maxAge: OAUTH_COOKIE_TTL_SEC,
  });
  return seeOther(googleAuthUrl(config, flow));
}
