import { lanternOrigins } from "@/lib/lantern";

// CSP. Google Fonts CSS from fonts.googleapis.com (style) and font files from
// fonts.gstatic.com (font). Next.js App Router injects inline bootstrap/hydration
// scripts, so script-src must permit inline (via 'unsafe-inline'); dev additionally
// needs 'unsafe-eval' (react-refresh/HMR) and a ws: connect-src for the HMR socket.
// img-src allows data:/blob: for generated QR codes and https: for signed object URLs.
// worker-src blob: lets PostHog session replay run its compression worker.
// connect-src adds the Soroban RPC server only while payers can use their own
// wallet (NONCUSTODIAL_ENABLED): their browser builds the escrow deposit itself
// and asks that server to simulate it.
// WalletConnect's relay, its modal's API and fonts, and its verify frame are
// allowed only while NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID is set: Freighter's
// mobile app reaches HeyPay only through them (src/components/wallet/freighter.ts).
// frame-ancestors admits Lantern's origins only while NEXT_PUBLIC_LANTERN_ORIGINS
// lists them (src/lib/lantern.ts): Lantern runs HeyPay in a frame and signs for
// it from there. Otherwise nothing may frame HeyPay.
// NOTE: 'unsafe-inline' for scripts is a known trade-off; a nonce/'strict-dynamic'
// CSP (nonce generated in proxy.ts per request) is the stricter hardening follow-up.
export function buildCsp(): string {
  const dev = process.env.NODE_ENV !== "production";
  const scriptSrc = ["'self'", "'unsafe-inline'", dev ? "'unsafe-eval'" : ""]
    .filter(Boolean)
    .join(" ");
  const walletConnect = Boolean(process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID?.trim());
  const connectSrc = [
    "'self'",
    dev ? "ws: http://localhost:*" : "",
    sorobanRpcOrigin(),
    walletConnect ? WALLETCONNECT_CONNECT : "",
  ]
    .filter(Boolean)
    .join(" ");
  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    `font-src 'self' https://fonts.gstatic.com${walletConnect ? " https://fonts.reown.com" : ""}`,
    "img-src 'self' data: blob: https:",
    `connect-src ${connectSrc}`,
    walletConnect ? `frame-src 'self' ${WALLETCONNECT_FRAME}` : "",
    "worker-src 'self' blob:",
    `frame-ancestors ${lanternOrigins().join(" ") || "'none'"}`,
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ]
    .filter(Boolean)
    .join("; ");
}

/** What WalletConnect's client and modal fetch from, as Reown's CSP guide lists it. */
const WALLETCONNECT_CONNECT = [
  "https://rpc.walletconnect.org",
  "https://rpc.walletconnect.com",
  "https://relay.walletconnect.org",
  "https://relay.walletconnect.com",
  "wss://relay.walletconnect.org",
  "wss://relay.walletconnect.com",
  "https://pulse.walletconnect.org",
  "https://pulse.walletconnect.com",
  "https://api.web3modal.org",
  "https://api.web3modal.com",
  "https://keys.walletconnect.org",
  "https://keys.walletconnect.com",
].join(" ");

/** The frame WalletConnect checks the page's origin with. */
const WALLETCONNECT_FRAME = [
  "https://verify.walletconnect.org",
  "https://verify.walletconnect.com",
].join(" ");

/** The Soroban RPC server's origin while the browser needs it, or "" otherwise. */
function sorobanRpcOrigin(): string {
  if (process.env.NONCUSTODIAL_ENABLED !== "true") return "";
  try {
    return new URL(process.env.SOROBAN_RPC_URL ?? "").origin;
  } catch {
    return ""; // unset or not a URL: nothing is allowed rather than something wrong
  }
}

export function applySecurityHeaders(res: { headers: Headers }): void {
  res.headers.set("Content-Security-Policy", buildCsp());
  res.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  // X-Frame-Options can't name another origin, and a browser that reads both
  // obeys frame-ancestors, so with Lantern on the CSP is the one rule.
  if (lanternOrigins().length === 0) res.headers.set("X-Frame-Options", "DENY");

  // Only the payer QR scanner uses the camera, but this header cannot be scoped to
  // its route: a policy binds to the document, and reaching /payer/scan through a
  // client-side link keeps the document (and its camera=()) of the page you came
  // from, so the scanner failed unless /payer/scan was loaded directly. 'self'
  // still keeps the camera away from third-party frames, and the browser still
  // asks the user before any page can open it.
  res.headers.set("Permissions-Policy", "camera=(self), microphone=(), geolocation=()");
}
