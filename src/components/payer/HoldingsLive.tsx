"use client";
import { useEffect, useState, type ReactNode } from "react";
import { CoinLogo, HeyPayMark, PesoChange } from "@/components/ui";
import { dec, displayAsset, displayPhp } from "@/lib/money";

/**
 * Dispatch on `window` after anything that moves the wallet balance (e.g. a
 * faucet claim), so the balance refreshes now instead of on the next poll.
 */
export const WALLET_UPDATED_EVENT = "heypay:wallet-updated";

export type HoldingRow = {
  asset: string;
  /** 7dp string. */
  balance: string;
  /** What a payment can use now (7dp string), when known. */
  available?: string;
  /** 2dp string, or null when the rail cannot price this token. */
  valuePhp: string | null;
  /** What the last 24 hours did to that value (signed, 2dp); null or absent when unknown. */
  dayChangePhp?: string | null;
  /** 1 unit in PHP (8dp string); null or absent when unpriced. */
  rate?: string | null;
  /** False for an issued asset the wallet has no trustline to yet. */
  canReceive?: boolean;
};

export type HoldingsSnapshot = {
  totalPhp: string;
  /** What the last 24 hours did to the total (signed, 2dp); null or absent when unknown. */
  dayChangePhp?: string | null;
  tokens: HoldingRow[];
  hasUnpricedBalance: boolean;
};

/**
 * The payer's portfolio: total value on top, one row per token beneath.
 *
 * A token with no rate shows its balance and a dash instead of a peso figure,
 * and sits outside the total — pretending an unpriced balance is worth ₱0 would
 * misstate the total downwards.
 */
export function HoldingsLive({
  initial,
  live = true,
  actions,
}: {
  initial: HoldingsSnapshot;
  live?: boolean;
  /** What can be done with the balance, under the total. */
  actions?: ReactNode;
}) {
  const [snapshot, setSnapshot] = useState(initial);

  useEffect(() => {
    if (!live) return;
    const controller = new AbortController();
    async function refresh() {
      try {
        const res = await fetch("/api/wallet", { signal: controller.signal });
        if (!res.ok) return;
        const data = (await res.json()) as {
          totalPhp: string;
          dayChangePhp?: string | null;
          hasUnpricedBalance: boolean;
          assets: {
            asset: string;
            balance: string;
            valuePhp: string | null;
            dayChangePhp?: string | null;
            rate: string | null;
          }[];
        };
        setSnapshot({
          totalPhp: data.totalPhp,
          dayChangePhp: data.dayChangePhp,
          hasUnpricedBalance: data.hasUnpricedBalance,
          tokens: data.assets.map((a) => ({
            asset: a.asset,
            balance: a.balance,
            valuePhp: a.valuePhp,
            dayChangePhp: a.dayChangePhp,
            rate: a.rate,
          })),
        });
      } catch {
        // network/abort — keep the last known value
      }
    }
    // Poll while the tab is visible; a hidden tab has no one to show a price to.
    const tick = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    // The server-rendered snapshot can be stale on arrival (back navigation,
    // bfcache), so refresh once straight away.
    tick();
    const id = setInterval(tick, 15_000);
    window.addEventListener("focus", tick);
    window.addEventListener(WALLET_UPDATED_EVENT, tick);
    document.addEventListener("visibilitychange", tick);
    return () => {
      controller.abort();
      clearInterval(id);
      window.removeEventListener("focus", tick);
      window.removeEventListener(WALLET_UPDATED_EVENT, tick);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [live]);

  return (
    <>
      <div className="relative overflow-hidden bg-primary p-stack-lg text-ink lg:px-8 lg:py-7">
        <HeyPayMark
          dot={false}
          className="absolute -bottom-6 -right-6 h-40 w-40 text-white/25 lg:h-60 lg:w-60"
        />
        <div className="relative">
          <p className="text-body-md font-medium">Total balance</p>
          <p className="font-display text-headline-lg font-bold tabular-nums sm:text-display-lg">
            {displayPhp(dec(snapshot.totalPhp))}
          </p>
          {snapshot.dayChangePhp && (
            <p className="mt-stack-sm flex flex-wrap items-center gap-stack-sm text-body-sm">
              <PesoChange change={snapshot.dayChangePhp} value={snapshot.totalPhp} chip />
              past 24 hours
            </p>
          )}
          {snapshot.hasUnpricedBalance && (
            <p className="mt-stack-sm text-body-sm">Excludes tokens with no available rate.</p>
          )}
          {actions && <div className="mt-stack-lg">{actions}</div>}
        </div>
      </div>
      <ul className="divide-y divide-outline-variant px-stack-lg py-stack-sm lg:px-8">
        {snapshot.tokens.map((t) => (
          <li
            key={t.asset}
            className="flex items-center justify-between gap-stack-md py-stack-md"
            data-testid={`holding-${t.asset}`}
          >
            <div className="flex min-w-0 items-center gap-3">
              <CoinLogo asset={t.asset} />
              <div className="min-w-0">
                <p className="font-display text-body-md font-bold">{t.asset}</p>
                <p className="font-mono text-body-sm text-on-surface-variant">
                  {displayAsset(dec(t.balance), t.asset)}
                </p>
                {t.rate && (
                  <p className="font-mono text-body-sm text-on-surface-variant">
                    1 {t.asset} = {displayPhp(dec(t.rate))}
                  </p>
                )}
              </div>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-0.5">
              <p className="font-mono text-body-md font-bold text-on-surface">
                {t.valuePhp === null ? (
                  <span className="text-on-surface-variant" title="No exchange rate available">
                    —
                  </span>
                ) : (
                  `≈ ${displayPhp(dec(t.valuePhp))}`
                )}
              </p>
              {t.dayChangePhp && t.valuePhp !== null && dec(t.valuePhp).greaterThan(0) && (
                <PesoChange change={t.dayChangePhp} value={t.valuePhp} className="text-body-sm" />
              )}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
