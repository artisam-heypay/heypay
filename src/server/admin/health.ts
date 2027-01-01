import "server-only";
import { Queue } from "bullmq";
import { redis } from "@/server/redis";
import { readWorkerHealth } from "@/server/queue/heartbeat";
import { QUEUE_NAMES } from "@/server/queue/queues";
import { pingStorage } from "@/server/storage/s3";
import { assertPaymongoConfig } from "@/server/rails/paymongo";
import { getNetworkPassphrase, isMainnet } from "@/server/stellar/horizon";

export type ComponentHealth = {
  name: "stellar" | "payouts" | "rates" | "redis" | "queue" | "worker" | "storage";
  status: "ok" | "degraded" | "down";
  detail: string;
  latencyMs?: number;
  queueDepth?: number;
};
export type SystemHealth = {
  status: "ok" | "degraded" | "down";
  checkedAt: string;
  components: ComponentHealth[];
};

const START = Date.now();

async function timed<T>(fn: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const t0 = Date.now();
  const value = await fn();
  return { value, ms: Date.now() - t0 };
}

// Reachability probes read only the status (or root JSON for Horizon). Asking
// for an uncompressed body keeps Node's Brotli decoder out of it
// (CVE-2026-111497): fetch feeds a `br` response to the decoder even when the
// body is never read. Horizon answers HEAD with 405, so keep GET and keep the
// timeout active until the caller finishes consuming or cancelling the body.
async function withFetchTimeout<T>(
  url: string,
  ms: number,
  consume: (res: Response) => Promise<T>,
  headers: Record<string, string> = {},
): Promise<T> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      method: "GET",
      headers: { "accept-encoding": "identity", ...headers },
    });
    return await consume(res);
  } finally {
    clearTimeout(t);
  }
}

function normalizeRail(raw?: string): string {
  return (raw ?? "")
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .toLowerCase();
}

async function checkStellar(): Promise<ComponentHealth> {
  const url =
    process.env.STELLAR_HORIZON_URL?.trim() ||
    (isMainnet() ? "" : "https://horizon-testnet.stellar.org");
  if (!url) {
    return { name: "stellar", status: "down", detail: "STELLAR_HORIZON_URL unset on mainnet" };
  }
  if (isMainnet()) {
    if (!url.startsWith("https://")) {
      return { name: "stellar", status: "down", detail: "STELLAR_HORIZON_URL must use https://" };
    }
    try {
      const host = new URL(url).hostname.toLowerCase();
      if (host.includes("testnet") || host.includes("futurenet")) {
        return {
          name: "stellar",
          status: "down",
          detail: `STELLAR_HORIZON_URL (${host}) points to a test network`,
        };
      }
    } catch {
      return { name: "stellar", status: "down", detail: "STELLAR_HORIZON_URL invalid" };
    }
  }
  try {
    const { value: result, ms } = await timed(() =>
      withFetchTimeout(url, 3000, async (res) => {
        if (!res.ok) {
          await res.body?.cancel().catch(() => undefined);
          return {
            status: "degraded" as const,
            detail: `Horizon ${res.status}`,
          };
        }
        const body = (await res.json().catch(() => null)) as {
          network_passphrase?: unknown;
        } | null;
        const passphrase =
          typeof body?.network_passphrase === "string" ? body.network_passphrase : null;
        if (isMainnet() && passphrase !== getNetworkPassphrase()) {
          return {
            status: "down" as const,
            detail: passphrase
              ? "Horizon network passphrase mismatch"
              : "Horizon response missing network_passphrase",
          };
        }
        if (passphrase && passphrase !== getNetworkPassphrase()) {
          return {
            status: "down" as const,
            detail: "Horizon network passphrase mismatch",
          };
        }
        return { status: "ok" as const, detail: `Horizon ${res.status}` };
      }),
    );
    return { name: "stellar", ...result, latencyMs: ms };
  } catch {
    return { name: "stellar", status: "down", detail: "Horizon unreachable" };
  }
}

async function checkPayouts(): Promise<ComponentHealth> {
  const railName = normalizeRail(process.env.PAYMENT_RAIL);
  if (railName === "paymongo") {
    try {
      assertPaymongoConfig();
    } catch (err) {
      return {
        name: "payouts",
        status: "down",
        detail: err instanceof Error ? err.message : "PayMongo configuration invalid",
      };
    }
    const key = process.env.PAYMONGO_SECRET_KEY!.trim();
    try {
      const { value: result, ms } = await timed(() =>
        withFetchTimeout(
          "https://api.paymongo.com/v2/wallets",
          3000,
          async (res) => {
            await res.body?.cancel().catch(() => undefined);
            if (res.status === 401 || res.status === 403) {
              return { status: "down" as const, detail: `PayMongo auth rejected (${res.status})` };
            }
            return res.ok
              ? { status: "ok" as const, detail: `PayMongo ${res.status}` }
              : { status: "degraded" as const, detail: `PayMongo ${res.status}` };
          },
          { Authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}` },
        ),
      );
      return { name: "payouts", ...result, latencyMs: ms };
    } catch {
      return { name: "payouts", status: "down", detail: "PayMongo unreachable" };
    }
  }
  if (isMainnet()) {
    return {
      name: "payouts",
      status: "down",
      detail: `PAYMENT_RAIL=${railName || "(unset)"} is not permitted on mainnet (paymongo required)`,
    };
  }
  if (railName !== "xendit") {
    return { name: "payouts", status: "ok", detail: "mock rail" };
  }
  const key = process.env.XENDIT_SECRET_KEY?.trim();
  if (!key) return { name: "payouts", status: "down", detail: "XENDIT_SECRET_KEY unset" };
  try {
    // The PHP balance is what every merchant payout is paid from, so it is the
    // number worth watching here, not just reachability.
    const { value: result, ms } = await timed(() =>
      withFetchTimeout(
        "https://api.xendit.co/balance",
        3000,
        async (res) => {
          if (!res.ok) {
            await res.body?.cancel().catch(() => undefined);
            return { status: "degraded" as const, detail: `Xendit ${res.status}` };
          }
          const body = (await res.json()) as { balance?: number };
          return {
            status: "ok" as const,
            detail: `Xendit balance ₱${Number(body.balance ?? 0).toLocaleString("en-PH")}`,
          };
        },
        { Authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}` },
      ),
    );
    return { name: "payouts", ...result, latencyMs: ms };
  } catch {
    return { name: "payouts", status: "down", detail: "Xendit unreachable" };
  }
}

async function checkRates(): Promise<ComponentHealth> {
  const url = "https://api.pro.coins.ph/openapi/quote/v1/ticker/bookTicker?symbol=XLMPHP";
  try {
    const { value: result, ms } = await timed(() =>
      withFetchTimeout(url, 3000, async (res) => {
        await res.body?.cancel().catch(() => undefined);
        return res.ok
          ? { status: "ok" as const, detail: `Coins.ph ${res.status}` }
          : { status: "degraded" as const, detail: `Coins.ph ${res.status}` };
      }),
    );
    return { name: "rates", ...result, latencyMs: ms };
  } catch {
    // CoinMarketCap still backs quotes when Coins.ph is down.
    return { name: "rates", status: "degraded", detail: "Coins.ph unreachable" };
  }
}

async function checkRedis(): Promise<ComponentHealth> {
  try {
    const { value: pong, ms } = await timed(() => redis.ping());
    return {
      name: "redis",
      status: pong === "PONG" ? "ok" : "degraded",
      detail: pong,
      latencyMs: ms,
    };
  } catch {
    return { name: "redis", status: "down", detail: "Redis unreachable" };
  }
}

async function checkQueue(): Promise<ComponentHealth> {
  const queue = new Queue(QUEUE_NAMES.settle, { connection: redis });
  try {
    const counts = await queue.getJobCounts("waiting", "active", "delayed", "failed");
    const depth = (counts.waiting ?? 0) + (counts.active ?? 0) + (counts.delayed ?? 0);
    return {
      name: "queue",
      status: (counts.failed ?? 0) > 0 ? "degraded" : "ok",
      detail: `waiting ${counts.waiting ?? 0} · active ${counts.active ?? 0} · failed ${counts.failed ?? 0}`,
      queueDepth: depth,
    };
  } catch {
    return { name: "queue", status: "down", detail: "BullMQ unreachable", queueDepth: 0 };
  } finally {
    await queue.close();
  }
}

async function checkWorker(): Promise<ComponentHealth> {
  const { status, lastSeenSec } = await readWorkerHealth();
  return {
    name: "worker",
    status,
    detail: lastSeenSec === null ? "No heartbeat" : `Last heartbeat ${lastSeenSec} s ago`,
  };
}

// Merchant logos and QRPH photos are uploaded here. With it down, onboarding
// still links a QRPH (the photo is kept only when it uploads) and payments are
// unaffected, so it degrades the system rather than taking it down.
async function checkStorage(): Promise<ComponentHealth> {
  if (!process.env.S3_BUCKET) {
    return { name: "storage", status: "degraded", detail: "S3_BUCKET unset" };
  }
  try {
    const { ms } = await timed(() => pingStorage(3000));
    return { name: "storage", status: "ok", detail: "Bucket reachable", latencyMs: ms };
  } catch {
    return { name: "storage", status: "degraded", detail: "Storage unreachable" };
  }
}

export async function checkHealth(): Promise<SystemHealth> {
  const components = await Promise.all([
    checkStellar(),
    checkPayouts(),
    checkRates(),
    checkRedis(),
    checkQueue(),
    checkWorker(),
    checkStorage(),
  ]);
  const anyDown = components.some((c) => c.status === "down");
  const anyDegraded = components.some((c) => c.status === "degraded");
  const status: SystemHealth["status"] = anyDown ? "down" : anyDegraded ? "degraded" : "ok";
  return { status, checkedAt: new Date().toISOString(), components };
}

export async function shallowHealth(): Promise<{ status: "ok"; uptimeSec: number }> {
  return { status: "ok", uptimeSec: Math.round((Date.now() - START) / 1000) };
}
