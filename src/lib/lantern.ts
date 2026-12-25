// Lantern (golantern.xyz) is a Stellar wallet that runs dApps inside itself:
// its Apps tab, in the Chrome extension and the Android app, loads a site in a
// frame and signs for it over `postMessage` (src/components/wallet/lantern.ts).
// An ordinary page can't reach it, so HeyPay pays with Lantern only while it is
// open inside Lantern; anywhere else the payer's own wallet is Freighter.
//
// The whole feature is off until `NEXT_PUBLIC_LANTERN_ORIGINS` lists the
// origins Lantern frames dApps from:
//
//   https://android.golantern.xyz                          the Android app (0.6.0+)
//   chrome-extension://iflpkjgolcbleombhldiibhojohjpnmd    the extension (pinned id, 0.6.3+)
//
// The same list is what the CSP's `frame-ancestors` admits, so an unconfigured
// deployment can't be framed by Lantern at all. Don't list `https://localhost`
// (Lantern 0.5.x on Android): every Capacitor app on a phone shares it. Only a
// full 32-letter extension id is accepted: the bare scheme would let any
// installed extension frame HeyPay. Plain http is accepted for this machine
// only, so a local stand-in for Lantern can frame a dev server. Being framed by one of these origins says
// which page framed us, not who wrote it (a sideloaded extension can claim the
// pinned id), so it is never treated as proof of anything: the server checks
// every signature itself.

/** Split a comma- or space-separated origin list, dropping anything that isn't an origin. */
export function parseLanternOrigins(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(/[\s,]+/)
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter(
      (s) =>
        /^https:\/\/[^/\s]+$/i.test(s) ||
        /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(s) ||
        /^chrome-extension:\/\/[a-p]{32}$/.test(s),
    );
}

/** The origins Lantern frames dApps from, from `NEXT_PUBLIC_LANTERN_ORIGINS`. */
export function lanternOrigins(): string[] {
  return parseLanternOrigins(process.env.NEXT_PUBLIC_LANTERN_ORIGINS);
}

/** True when this deployment lets Lantern frame it at all. */
export function isLanternEnabled(): boolean {
  return lanternOrigins().length > 0;
}

/**
 * Set by proxy.ts when a page loads in a cross-site frame while Lantern is on.
 * The cookie is partitioned under the framing site, so it only ever comes back
 * from inside Lantern's frame, and tells the server to answer as Lantern's
 * frame needs: cookies that survive being framed, and Lantern's name.
 */
export const LANTERN_FRAME_COOKIE = "heypay_in_lantern";

/**
 * The origin of the page framing this one, or null when it isn't framed or the
 * browser won't say. `ancestorOrigins` is Chromium's (and so Android WebView's);
 * the referrer is the fallback, and is the framing page on a first load.
 */
export function parentOrigin(): string | null {
  if (typeof window === "undefined" || window.self === window.top) return null;
  const ancestors = (window.location as Location & { ancestorOrigins?: DOMStringList })
    .ancestorOrigins;
  if (ancestors && ancestors.length > 0) return ancestors.item(0);
  try {
    return document.referrer ? new URL(document.referrer).origin : null;
  } catch {
    return null;
  }
}

/** True when this page is running inside Lantern's Apps tab. */
export function isInLantern(): boolean {
  const parent = parentOrigin();
  return parent !== null && lanternOrigins().includes(parent);
}
