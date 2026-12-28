import { Icon } from "@/components/ui";
import { dec, displayPhp } from "@/lib/money";
import type { EarningsRange, MerchantEarnings } from "@/server/merchant/service";

const PERIOD: Record<EarningsRange, string | null> = {
  "1d": "vs previous 24 hours",
  "1w": "vs previous week",
  "1m": "vs previous 30 days",
  all: null,
};

export function EarningsCards({ earnings }: { earnings: MerchantEarnings }) {
  const change = earnings.changePct;
  const up = (change ?? 0) >= 0;
  const period = PERIOD[earnings.range];
  return (
    <div className="grid grid-cols-1 gap-stack-lg md:grid-cols-2">
      <div className="tonal-card rounded-xl p-stack-lg">
        <p className="text-label-md uppercase text-on-surface-variant">Total settled</p>
        <p className="mt-stack-sm font-display text-headline-lg text-primary sm:text-display-lg">
          {displayPhp(dec(earnings.totalSettledPhp))}
        </p>
        <p className="mt-stack-sm flex flex-wrap items-center gap-x-stack-sm gap-y-1 text-body-sm text-on-surface-variant">
          <span>
            {earnings.settledCount} {earnings.settledCount === 1 ? "payment" : "payments"} paid out
          </span>
          {change !== null && period && (
            <span
              className={`inline-flex items-center gap-1 font-medium ${up ? "text-primary-ink" : "text-error"}`}
            >
              <Icon name={up ? "trending_up" : "trending_down"} className="text-base" />
              {up ? "+" : ""}
              {change}% {period}
            </span>
          )}
        </p>
      </div>
      <div className="tonal-card rounded-xl p-stack-lg">
        <p className="text-label-md uppercase text-on-surface-variant">Pending payouts</p>
        <p className="mt-stack-sm font-display text-headline-lg text-secondary-ink sm:text-display-lg">
          {displayPhp(dec(earnings.pendingPhp))}
        </p>
        <p className="mt-stack-sm inline-flex items-center gap-stack-sm text-body-sm text-on-surface-variant">
          {earnings.pendingCount > 0 && (
            <span className="h-1.5 w-1.5 rounded-full bg-secondary motion-safe:animate-pulse" />
          )}
          {earnings.pendingCount > 0
            ? `${earnings.pendingCount} on the way to your account`
            : "Nothing on the way right now"}
        </p>
      </div>
    </div>
  );
}
