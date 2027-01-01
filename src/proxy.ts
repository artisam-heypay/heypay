import { NextRequest, NextResponse } from "next/server";
import { lookupSession, SESSION_COOKIE } from "@/server/auth/sessions";
import { evaluateAccess, requiredRoleForPath } from "@/lib/route-roles";
import { isPayLink, PAY_LINK_COOKIE, PAY_LINK_TTL_SEC } from "@/lib/auth-redirect";
import { applySecurityHeaders } from "@/lib/security-headers";
import { isLanternEnabled, LANTERN_FRAME_COOKIE } from "@/lib/lantern";

export async function proxy(req: NextRequest): Promise<NextResponse> {
  const { pathname } = req.nextUrl;

  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const user = requiredRoleForPath(pathname) === "public" ? null : await lookupSession(token);
  const decision = evaluateAccess(pathname, user?.role ?? null);

  let res: NextResponse;
  if (decision === "login") {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    res = NextResponse.redirect(url);
    // A store's payment link has to survive the sign-in (auth/after-sign-in.ts).
    if (isPayLink(pathname)) {
      res.cookies.set(PAY_LINK_COOKIE, pathname, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        maxAge: PAY_LINK_TTL_SEC,
      });
    }
  } else if (decision === "forbidden") {
    // The branded page, with a way back to the account's own dashboard; the
    // address bar keeps the URL that was asked for.
    res = NextResponse.rewrite(new URL("/403", req.url), { status: 403 });
  } else {
    res = NextResponse.next();
  }

  // Security headers on EVERY response (allow/redirect/forbidden alike).
  applySecurityHeaders(res);
  markLanternFrame(req, res);
  return res;
}

/**
 * A page loading into another site's frame, while Lantern is on, can only be
 * loading into Lantern (the CSP's frame-ancestors admits nothing else). Mark
 * it with a cookie partitioned under the framing site, so every later request
 * from inside that frame says so too (server/wallet/lantern-frame.ts).
 */
function markLanternFrame(req: NextRequest, res: NextResponse): void {
  if (!isLanternEnabled()) return;
  if (req.headers.get("sec-fetch-dest") !== "iframe") return;
  if (req.headers.get("sec-fetch-site") !== "cross-site") return;
  res.cookies.set(LANTERN_FRAME_COOKIE, "1", {
    httpOnly: true,
    secure: true,
    sameSite: "none",
    partitioned: true,
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
}

export const config = {
  // Run on all paths except Next internals, static assets, and the PostHog
  // ingest rewrite (public, high-volume; no session lookup needed).
  matcher: ["/((?!_next/static|_next/image|favicon.ico|ingest/).*)"],
};
