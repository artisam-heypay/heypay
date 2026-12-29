"use client";
import { useEffect, useRef, useState } from "react";
import type { SystemHealth } from "@/server/admin/health";
import type { IconName } from "@/lib/icons";
import { formatDayTime } from "@/lib/dates";
import { Icon } from "@/components/ui";
import { StatBadge } from "@/components/admin/StatBadge";

const TONE = { ok: "settled", degraded: "pending", down: "error" } as const;
const LABEL = { ok: "OK", degraded: "Degraded", down: "Down" } as const;
const ICON: Record<string, IconName> = {
  stellar: "star",
  payouts: "payments",
  rates: "currency_exchange",
  redis: "memory",
  queue: "stacks",
  worker: "settings",
  storage: "cloud",
};

const IMPACT: Record<string, string> = {
  stellar: "Crypto transfers and wallet balance checks can't go through.",
  payouts: "Shops can't receive peso payouts right now.",
  rates: "New payment quotes can't lock an exchange rate.",
  redis: "Background jobs and rate limits are affected.",
  queue: "Pending settlements may be delayed.",
  worker: "Payments can't finish until it is back.",
  storage: "New shop logos and QR photos can't be uploaded.",
};

function isSystemHealth(value: unknown): value is SystemHealth {
  return (
    typeof value === "object" &&
    value !== null &&
    "status" in value &&
    "components" in value &&
    Array.isArray((value as SystemHealth).components)
  );
}

export function HealthTiles({ initial }: { initial: SystemHealth }) {
  const [health, setHealth] = useState<SystemHealth>(initial);
  const [refreshing, setRefreshing] = useState(false);
  const [stale, setStale] = useState(false);
  const reduced = useRef(false);
  const fetching = useRef(false);

  useEffect(() => {
    reduced.current =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const id = setInterval(async () => {
      if (fetching.current) return;
      fetching.current = true;
      setRefreshing(true);
      try {
        const res = await fetch("/api/admin/health", { credentials: "same-origin" });
        // The health route intentionally returns HTTP 503 with a complete "down" JSON report.
        const body: unknown = await res.json().catch(() => null);
        if (isSystemHealth(body)) {
          setHealth(body);
          setStale(false);
        } else {
          setStale(true);
        }
      } catch {
        setStale(true);
      } finally {
        setRefreshing(false);
        fetching.current = false;
      }
    }, 10_000);
    return () => clearInterval(id);
  }, []);

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-stack-sm">
        <StatBadge tone={TONE[health.status]} pulse={health.status === "degraded"}>
          {LABEL[health.status]}
        </StatBadge>
        <span
          className="flex items-center gap-stack-sm text-body-sm text-on-surface-variant"
          aria-live="polite"
        >
          {refreshing && !reduced.current ? (
            <Icon name="sync" className="animate-spin text-primary-ink" />
          ) : null}
          {refreshing
            ? "Updating…"
            : stale
              ? `Last checked ${formatDayTime(health.checkedAt)} PHT (refresh failed)`
              : `Checked ${formatDayTime(health.checkedAt)} PHT`}
        </span>
      </div>

      <div className="mt-stack-lg grid grid-cols-1 gap-stack-lg sm:grid-cols-2 xl:grid-cols-3">
        {health.components.map((c) => (
          <div key={c.name} className="tonal-card rounded-lg p-stack-lg">
            {/* The chip wraps under a long name rather than running into it. */}
            <div className="flex flex-wrap items-center justify-between gap-stack-sm">
              <span className="flex min-w-0 items-center gap-stack-sm font-display text-headline-md capitalize text-on-surface">
                <Icon name={ICON[c.name] ?? "monitor_heart"} className="text-primary-ink" />
                {c.name}
              </span>
              <StatBadge tone={TONE[c.status]} pulse={c.status === "degraded"}>
                {LABEL[c.status]}
              </StatBadge>
            </div>
            {c.status !== "ok" && IMPACT[c.name] ? (
              <p className="mt-stack-sm text-body-sm font-medium text-on-surface">
                {IMPACT[c.name]}
              </p>
            ) : null}
            <p className="mt-stack-sm font-mono text-mono-data text-on-surface-variant">
              {c.detail}
            </p>
            {typeof c.latencyMs === "number" ? (
              <p className="mt-1 font-mono text-mono-data text-on-surface-variant">
                {c.latencyMs} ms
              </p>
            ) : null}
            {typeof c.queueDepth === "number" ? (
              <p className="mt-1 font-mono text-mono-data text-on-surface-variant">
                Queue depth: {c.queueDepth}
              </p>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}
