// src/server/webhooks/send.ts
//
// Posts to an address a merchant typed in, so it must never reach anything
// inside HeyPay's own network. The address is resolved once, every answer has to
// be public, and the connection goes to the very address that was checked: a name
// that answers differently a moment later gains nothing.
import "server-only";
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { isMainnet } from "@/server/stellar/horizon";

const TIMEOUT_MS = 10_000;
/** How much of the answer is read, and thrown away, before hanging up. */
const MAX_ANSWER_BYTES = 64 * 1024;

// Kept apart: Node also compares an IPv4 address with IPv6 ranges, as ::ffff:a.b.c.d.
const notPublic4 = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], // this network
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relays
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
] as const) {
  notPublic4.addSubnet(net, prefix, "ipv4");
}
const notPublic6 = new BlockList();
for (const [net, prefix] of [
  // Only 2000::/3 is public. These two hold unspecified, loopback, IPv4-mapped and
  // -compatible, NAT64, unique local, link-local and multicast addresses.
  ["::", 3],
  ["4000::", 2],
  ["8000::", 1],
  ["2001::", 23], // protocol assignments, Teredo
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4
  ["3ffe::", 16], // retired test network
  ["3fff::", 20], // documentation
] as const) {
  notPublic6.addSubnet(net, prefix, "ipv6");
}

/** Whether an IP address is one anybody on the internet can reach. */
export function isPublicAddress(address: string): boolean {
  switch (isIP(address)) {
    case 4:
      return !notPublic4.check(address, "ipv4");
    case 6:
      return !notPublic6.check(address, "ipv6");
    default:
      return false;
  }
}

/** For tests on one machine: http and local addresses. Never on mainnet. */
const allowLocal = (): boolean => process.env.WEBHOOK_ALLOW_LOCAL === "true" && !isMainnet();

/** An address HeyPay will not send to. Its message is written for the merchant. */
export class WebhookUrlError extends Error {}
const NOT_PUBLIC = "This address is not on the public internet.";
const NOT_FOUND = "This web address could not be found.";

/** The address as HeyPay will call it; throws a WebhookUrlError when it will not. */
export function parseWebhookUrl(raw: string): URL {
  if (!URL.canParse(raw)) {
    throw new WebhookUrlError("Enter a full web address, like https://shop.example/heypay.");
  }
  const url = new URL(raw);
  const local = allowLocal();
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new WebhookUrlError("The address must start with https://.");
  }
  if (url.username || url.password) {
    throw new WebhookUrlError("Leave the user name and password out of the address.");
  }
  if (!local) {
    const port = Number(url.port || 443);
    if (port !== 443 && port < 1024) {
      throw new WebhookUrlError("Use port 443, or a port above 1023.");
    }
    // The connection skips `lookup` for an IP address, so it is checked here.
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && !isPublicAddress(host)) throw new WebhookUrlError(NOT_PUBLIC);
  }
  return url;
}

/**
 * Every address of a host, IPv4 first. Asked of the DNS server directly: `dns.lookup`
 * holds one of the four threads the whole process shares, so a shop whose name is slow
 * to answer would make the settle job's own calls wait.
 */
async function resolveHost(hostname: string): Promise<dns.LookupAddress[]> {
  // Names like localhost are only in the hosts file, which a DNS server does not read.
  if (allowLocal()) return dns.promises.lookup(hostname, { all: true });
  const resolver = new dns.promises.Resolver({ timeout: 2_000, tries: 2 });
  const [v4, v6] = await Promise.allSettled([
    resolver.resolve4(hostname),
    resolver.resolve6(hostname),
  ]);
  const found = [
    ...(v4.status === "fulfilled" ? v4.value.map((address) => ({ address, family: 4 })) : []),
    ...(v6.status === "fulfilled" ? v6.value.map((address) => ({ address, family: 6 })) : []),
  ];
  if (found.length === 0) throw new WebhookUrlError(NOT_FOUND);
  return found;
}

/** Resolves a host for the connection, and refuses it if any answer is not public. */
const checkedLookup: LookupFunction = (hostname, options, callback) => {
  resolveHost(hostname).then(
    (addresses) => {
      if (!allowLocal() && !addresses.every((a) => isPublicAddress(a.address))) {
        return callback(new WebhookUrlError(NOT_PUBLIC), "", 0);
      }
      if (options.all) return callback(null, addresses);
      callback(null, addresses[0]!.address, addresses[0]!.family);
    },
    (err: NodeJS.ErrnoException) => callback(err, "", 0),
  );
};

function reasonFor(err: unknown): string {
  if (err instanceof WebhookUrlError) return err.message;
  const code = String((err as NodeJS.ErrnoException).code ?? "");
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return NOT_FOUND;
  if (code === "ECONNREFUSED") return "The server refused the connection.";
  if (/CERT|SSL|TLS|UNABLE_TO|SELF_SIGNED/.test(code)) {
    return "The server's security certificate is not valid.";
  }
  return "The connection was lost before an answer came.";
}

/** What came of one attempt: the answer's status code, or a plain reason there is none. */
export type SendResult = { statusCode: number | null; error: string | null; durationMs: number };

/**
 * Posts `body` once. It follows no redirect, keeps nothing of the answer but its
 * status code, and is over within 10 seconds whatever the other side does.
 */
export async function postWebhook(
  rawUrl: string,
  headers: Record<string, string>,
  body: string,
): Promise<SendResult> {
  const started = performance.now();
  const outcome = await new Promise<Omit<SendResult, "durationMs">>((resolve) => {
    let url: URL;
    try {
      url = parseWebhookUrl(rawUrl);
    } catch (err) {
      return resolve({ statusCode: null, error: reasonFor(err) });
    }
    const req = (url.protocol === "http:" ? http : https).request(url, {
      method: "POST",
      headers: { ...headers, "Content-Length": Buffer.byteLength(body) },
      lookup: checkedLookup,
      agent: false,
    });
    let statusCode: number | null = null;
    /** Once there is a status code, that is the answer, however the connection ends. */
    const finish = (reason: string | null) => {
      clearTimeout(timer);
      req.destroy();
      if (statusCode === null) return resolve({ statusCode, error: reason });
      const redirected = statusCode >= 300 && statusCode < 400;
      resolve({ statusCode, error: redirected ? "The address sends to another address." : null });
    };
    const timer = setTimeout(() => finish("No answer within 10 seconds."), TIMEOUT_MS);
    req.on("error", (err) => finish(reasonFor(err)));
    req.on("response", (res) => {
      statusCode = res.statusCode ?? null;
      // Read only so the shop's server can finish writing, and only up to a point.
      let read = 0;
      res.on("data", (chunk: Buffer) => {
        read += chunk.length;
        if (read > MAX_ANSWER_BYTES) finish(null);
      });
      res.on("error", () => finish(null));
      res.on("close", () => finish(null));
    });
    req.end(body);
  });
  return { ...outcome, durationMs: Math.round(performance.now() - started) };
}
