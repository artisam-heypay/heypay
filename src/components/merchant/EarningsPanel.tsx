import { HeyPayMark, PesoChange } from "@/components/ui";
import { dec, displayPhp } from "@/lib/money";
import type { EarningsRange, MerchantEarnings } from "@/server/merchant/service";
import { EarningsChart } from "./EarningsChart";
import { RangeFilter } from "./RangeFilter";

const COMPARED_WITH: Record<EarningsRange, string> = {
  "1d": "vs the 24 hours before",
  "1w": "vs the 7 days before",
  "1m": "vs the 30 days before",
  all: "",
};

/** What the shop was paid in the chosen period, how that compares, and its shape over time. */
export function EarningsPanel({ earnings }: { earnings: MerchantEarnings }) {
  return (
    <section
      aria-labelledby="earnings-heading"
      className="tonal-card flex flex-col overflow-hidden rounded-xl"
    >
      <div className="relative bg-primary p-stack-lg text-ink">
        <HeyPayMark
          dot={false}
          className="absolute -bottom-8 -right-8 h-44 w-44 text-white/25 lg:h-56 lg:w-56"
        />
        <div className="relative">
          <h2 id="earnings-heading" className="text-body-md font-medium">
            Paid to your account
          </h2>
          <p className="font-display text-headline-lg font-bold tabular-nums sm:text-display-lg">
            {displayPhp(dec(earnings.totalSettledPhp))}
          </p>
        </div>
        <p className="relative mt-stack-sm flex flex-wrap items-center gap-stack-sm text-body-sm">
          {earnings.changePhp !== null && (
            <>
              <PesoChange change={earnings.changePhp} value={earnings.totalSettledPhp} chip />
              <span>{COMPARED_WITH[earnings.range]}</span>
              <span aria-hidden>·</span>
            </>
          )}
          <span>
            {earnings.settledCount} {earnings.settledCount === 1 ? "payment" : "payments"}
          </span>
        </p>
      </div>
      <EarningsChart series={earnings.series} bucket={earnings.bucket}>
        <RangeFilter current={earnings.range} />
      </EarningsChart>
    </section>
  );
}
