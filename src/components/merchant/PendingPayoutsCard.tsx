import { dec, displayPhp } from "@/lib/money";
import type { MerchantEarnings } from "@/server/merchant/service";

/** Pesos customers have paid that have not reached the shop's account yet. */
export function PendingPayoutsCard({
  pendingPhp,
  pendingCount,
}: Pick<MerchantEarnings, "pendingPhp" | "pendingCount">) {
  return (
    <section
      aria-labelledby="pending-heading"
      className="flex flex-col gap-1 rounded-xl bg-ink p-stack-lg text-on-ink"
    >
      <h2 id="pending-heading" className="text-body-md font-medium text-on-ink-variant">
        On the way to you
      </h2>
      <p className="font-display text-headline-lg font-bold tabular-nums">
        {displayPhp(dec(pendingPhp))}
      </p>
      <p className="flex items-center gap-stack-sm text-body-sm text-on-ink-variant">
        {pendingCount > 0 && (
          <span aria-hidden className="animate-status-pulse h-2 w-2 rounded-full bg-primary" />
        )}
        {pendingCount > 0
          ? `${pendingCount} ${pendingCount === 1 ? "payment" : "payments"} being paid out`
          : "Nothing waiting right now"}
      </p>
    </section>
  );
}
