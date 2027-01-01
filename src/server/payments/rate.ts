// src/server/payments/rate.ts
import "server-only";
import { dec, Decimal } from "@/lib/money";
import type { PaymentAsset } from "@/lib/assets";
import { db } from "@/server/db";
import { rail } from "@/server/rails";

// Any amount prices the pair; the rate is per unit.
const RATE_PROBE_PHP = dec("100");

/**
 * How long a persisted rate is served before we ask the rail again. Kept in step
 * with the dashboard's 15s poll so balances follow the market; the snapshot is
 * shared across users, so the rail still sees at most one probe per window.
 */
const RATE_TTL_MS = Number(process.env.RATE_SNAPSHOT_TTL_MS ?? 15_000);

/** Marks snapshots written by a display probe rather than by a real quote. */
const PROBE_SUFFIX = ":probe";

type Snapshot = { rate: Decimal; fetchedAt: Date };

async function latestSnapshot(asset: PaymentAsset): Promise<Snapshot | null> {
  const row = await db.exchangeRateSnapshot.findFirst({
    where: { pair: `${asset}PHP` },
    orderBy: { fetchedAt: "desc" },
    select: { rate: true, fetchedAt: true },
  });
  return row ? { rate: dec(row.rate.toString()), fetchedAt: row.fetchedAt } : null;
}

async function probeRail(asset: PaymentAsset): Promise<{ rate: Decimal; source: string } | null> {
  try {
    const quote = await rail.getQuote({ sell: asset, buy: "PHP", phpAmount: RATE_PROBE_PHP });
    return { rate: quote.rate, source: quote.source };
  } catch {
    return null; // price source down or refusing; the caller falls back to the snapshot
  }
}

/**
 * Reference `asset`→PHP rate (1 unit = N PHP) for approximate balance display.
 *
 * Reads a persisted ExchangeRateSnapshot first and serves it while it is fresh,
 * so rendering a wallet costs a DB read rather than a rail round-trip per token.
 * Once stale, it re-probes the rail and persists the result.
 *
 * If the probe fails it falls back to the stale snapshot: a rate from minutes
 * ago is a far better answer than none, because a null rate hides the token's
 * value entirely and drops it out of the portfolio total. Only an asset that has
 * never been priced — no snapshot, no successful probe — returns null.
 */
export async function getAssetRate(asset: PaymentAsset): Promise<Decimal | null> {
  const snapshot = await latestSnapshot(asset);
  const isFresh = snapshot !== null && Date.now() - snapshot.fetchedAt.getTime() < RATE_TTL_MS;
  if (isFresh) return snapshot.rate;

  // A rail that cannot trade the pair cannot price it. Serving a stale rate for
  // an asset the rail has stopped supporting would imply it is still sellable.
  if (!rail.supportsAsset(asset)) return null;

  const probed = await probeRail(asset);
  if (probed === null) return snapshot?.rate ?? null;

  await db.exchangeRateSnapshot
    .create({
      data: {
        pair: `${asset}PHP`,
        rate: probed.rate.toFixed(8),
        source: `${probed.source}${PROBE_SUFFIX}`,
      },
    })
    .catch(() => {
      // Caching is best-effort; a failed write must not fail the page.
    });
  return probed.rate;
}

const HOUR_MS = 60 * 60_000;
/** How far from exactly 24 hours ago a rate may be and still stand for "a day ago". */
const DAY_AGO_SLACK_MS = 2 * HOUR_MS;
/** The worker keeps one rate an hour, so tomorrow always has a rate to compare with. */
const RECORD_EVERY_MS = 55 * 60_000;

/**
 * What 1 unit of `asset` was worth in PHP a day ago: the recorded rate nearest to
 * 24 hours back. Null when none was recorded around then, so a change is only ever
 * shown between two real rates.
 */
export async function getAssetRateDayAgo(
  asset: PaymentAsset,
  now: Date = new Date(),
): Promise<Decimal | null> {
  const dayAgo = new Date(now.getTime() - 24 * HOUR_MS);
  const pair = `${asset}PHP`;
  const select = { rate: true, fetchedAt: true };
  const [before, after] = await Promise.all([
    db.exchangeRateSnapshot.findFirst({
      where: {
        pair,
        fetchedAt: { lte: dayAgo, gte: new Date(dayAgo.getTime() - DAY_AGO_SLACK_MS) },
      },
      orderBy: { fetchedAt: "desc" },
      select,
    }),
    db.exchangeRateSnapshot.findFirst({
      where: {
        pair,
        fetchedAt: { gt: dayAgo, lte: new Date(dayAgo.getTime() + DAY_AGO_SLACK_MS) },
      },
      orderBy: { fetchedAt: "asc" },
      select,
    }),
  ]);
  const distance = (row: { fetchedAt: Date }) =>
    Math.abs(row.fetchedAt.getTime() - dayAgo.getTime());
  const nearest = before && after ? (distance(before) <= distance(after) ? before : after) : null;
  const row = nearest ?? before ?? after;
  return row ? dec(row.rate.toString()) : null;
}

/** Records a rate for each asset that has none from the last hour. */
export async function recordAssetRates(assets: PaymentAsset[]): Promise<void> {
  for (const asset of assets) {
    const latest = await latestSnapshot(asset);
    if (latest && Date.now() - latest.fetchedAt.getTime() < RECORD_EVERY_MS) continue;
    await getAssetRate(asset);
  }
}

/** Back-compat helper for the XLM leg. */
export function getXlmPhpRate(): Promise<Decimal | null> {
  return getAssetRate("XLM");
}
