import "server-only";
import { cookies, headers } from "next/headers";
import { isLanternEnabled, LANTERN_FRAME_COOKIE } from "@/lib/lantern";
import type { OwnWalletName } from "@/components/wallet/OwnWalletName";

/**
 * Whether this request comes from HeyPay open inside Lantern's Apps tab: the
 * page itself loading into Lantern's frame, or anything after it, which carries
 * the cookie proxy.ts set on that load. Only a Lantern origin may frame HeyPay
 * (the CSP's frame-ancestors), and the cookie is partitioned under the framing
 * site, so neither turns up anywhere else. Nothing here is trusted for more
 * than how to answer: cookie flags and the wallet's name.
 */
export async function inLanternFrame(): Promise<boolean> {
  if (!isLanternEnabled()) return false;
  const [store, h] = await Promise.all([cookies(), headers()]);
  if (store.get(LANTERN_FRAME_COOKIE)) return true;
  return h.get("sec-fetch-dest") === "iframe" && h.get("sec-fetch-site") === "cross-site";
}

/** The payer's own wallet as the screens name it here. */
export async function ownWalletName(): Promise<OwnWalletName> {
  return (await inLanternFrame()) ? "Lantern" : "Freighter";
}

/**
 * Flags for a cookie HeyPay's own pages must get back. Inside Lantern the page
 * is framed by another site, where a `Lax` cookie is never sent and the payer
 * would be signed out on their next request: there it is `SameSite=None` and
 * partitioned (CHIPS), kept under Lantern's site, so it is sent inside
 * Lantern's frame and nowhere else.
 */
export async function firstPartyCookieFlags(): Promise<{
  secure: boolean;
  sameSite: "lax" | "none";
  partitioned?: true;
}> {
  return (await inLanternFrame())
    ? { secure: true, sameSite: "none", partitioned: true }
    : { secure: process.env.NODE_ENV === "production", sameSite: "lax" };
}

/**
 * Removes a cookie set with {@link firstPartyCookieFlags}. A partitioned
 * cookie is only removed by a `Set-Cookie` that is partitioned too, so inside
 * Lantern it is expired with the same flags rather than deleted by name.
 */
export async function expireFirstPartyCookie(name: string): Promise<void> {
  const store = await cookies();
  const flags = await firstPartyCookieFlags();
  if (flags.partitioned) store.set(name, "", { httpOnly: true, path: "/", ...flags, maxAge: 0 });
  else store.delete(name);
}
