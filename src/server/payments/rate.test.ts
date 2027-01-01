import { describe, it, expect, beforeEach, vi } from "vitest";
import { resetDb } from "../../../tests/helpers/db";
import { db } from "@/server/db";
import { dec } from "@/lib/money";

const { getQuote, supportsAsset } = vi.hoisted(() => ({
  getQuote: vi.fn(),
  supportsAsset: vi.fn((_asset: string) => true),
}));
vi.mock("@/server/rails", () => ({
  rail: {
    supportsAsset: (a: string) => supportsAsset(a),
    getQuote: (i: unknown) => getQuote(i),
  },
}));

import { getAssetRate, getAssetRateDayAgo, recordAssetRates } from "./rate";

/** Write a snapshot aged `ageMs` into the past. */
async function seedSnapshot(pair: string, rate: string, ageMs = 0) {
  await db.exchangeRateSnapshot.create({
    data: { pair, rate, source: "COINSPH", fetchedAt: new Date(Date.now() - ageMs) },
  });
}

const STALE = 10 * 60_000; // older than the 15-second TTL

describe("getAssetRate", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    supportsAsset.mockReturnValue(true);
    await resetDb();
  });

  it("serves a fresh snapshot without touching the rail", async () => {
    await seedSnapshot("USDTPHP", "58.00000000");
    expect((await getAssetRate("USDT"))?.toFixed(2)).toBe("58.00");
    expect(getQuote).not.toHaveBeenCalled();
  });

  it("re-probes once the snapshot is stale, and persists the new rate", async () => {
    await seedSnapshot("USDCPHP", "50.00000000", STALE);
    getQuote.mockResolvedValue({ rate: dec("61.677"), source: "CMC" });

    expect((await getAssetRate("USDC"))?.toFixed(3)).toBe("61.677");
    expect(getQuote).toHaveBeenCalled();

    // Persisted, so the next read is a cheap DB hit rather than a rail call.
    const latest = await db.exchangeRateSnapshot.findFirstOrThrow({
      where: { pair: "USDCPHP" },
      orderBy: { fetchedAt: "desc" },
    });
    expect(latest.rate.toFixed(3)).toBe("61.677");
    expect(latest.source).toBe("CMC:probe"); // tagged with the source that priced it

    getQuote.mockClear();
    expect((await getAssetRate("USDC"))?.toFixed(3)).toBe("61.677");
    expect(getQuote).not.toHaveBeenCalled();
  });

  it("falls back to a stale rate when the probe fails, rather than hiding the token", async () => {
    // A null rate blanks the token's value and drops it from the portfolio
    // total; a rate from ten minutes ago is a far better answer.
    await seedSnapshot("USDCPHP", "61.00000000", STALE);
    getQuote.mockRejectedValue(new Error("rates unavailable"));

    expect((await getAssetRate("USDC"))?.toFixed(2)).toBe("61.00");
  });

  it("costs a single call for a pair that prices at the first probe", async () => {
    getQuote.mockResolvedValue({ rate: dec("7.299"), source: "COINSPH" });
    expect((await getAssetRate("XLM"))?.toString()).toBe("7.299");
    expect(getQuote).toHaveBeenCalledOnce();
  });

  it("returns null when a never-priced asset cannot be priced", async () => {
    getQuote.mockRejectedValue(new Error("Asset unavailable"));
    expect(await getAssetRate("USDT")).toBeNull();
    expect(getQuote).toHaveBeenCalledOnce();
  });

  it("returns null for an asset the rail no longer trades, even with a snapshot", async () => {
    // A stale rate would imply the token is still sellable for PHP.
    await seedSnapshot("USDCPHP", "61.00000000", STALE);
    supportsAsset.mockReturnValue(false);

    expect(await getAssetRate("USDC")).toBeNull();
    expect(getQuote).not.toHaveBeenCalled();
  });
});

const HOUR = 60 * 60_000;

describe("getAssetRateDayAgo", () => {
  beforeEach(resetDb);

  it("takes the recorded rate nearest to 24 hours ago", async () => {
    await seedSnapshot("XLMPHP", "13.00000000", 25.5 * HOUR);
    await seedSnapshot("XLMPHP", "14.00000000", 23.8 * HOUR);
    await seedSnapshot("XLMPHP", "15.00000000", 0);
    expect((await getAssetRateDayAgo("XLM"))?.toFixed(2)).toBe("14.00");
  });

  it("is null when no rate was recorded around then, or only another coin's", async () => {
    await seedSnapshot("XLMPHP", "12.00000000", 30 * HOUR);
    await seedSnapshot("XLMPHP", "15.00000000", 5 * HOUR);
    await seedSnapshot("USDCPHP", "58.00000000", 24 * HOUR);
    expect(await getAssetRateDayAgo("XLM")).toBeNull();
  });
});

describe("recordAssetRates", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    supportsAsset.mockReturnValue(true);
    await resetDb();
  });

  it("asks the rail only for a coin with no rate from the last hour", async () => {
    getQuote.mockResolvedValue({ rate: dec("14"), source: "CMC" });
    await seedSnapshot("XLMPHP", "13.00000000", 2 * HOUR);
    await seedSnapshot("USDCPHP", "58.00000000", 10 * 60_000);

    await recordAssetRates(["XLM", "USDC"]);
    expect(getQuote).toHaveBeenCalledOnce();
    expect(getQuote).toHaveBeenCalledWith(expect.objectContaining({ sell: "XLM" }));
    expect(await db.exchangeRateSnapshot.count({ where: { pair: "XLMPHP" } })).toBe(2);
  });
});
