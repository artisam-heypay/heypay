import Link from "next/link";
import { CoinLogo, Icon } from "@/components/ui";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { formatDayTime } from "@/lib/dates";
import { dec, displayAssetShort, displayPhp } from "@/lib/money";
import type { MerchantTxItem } from "@/server/merchant/service";

function shopStatusLabel(status: string, bankShort?: string): string | undefined {
  if (status === "SETTLED") return bankShort ? `Paid to ${bankShort}` : "Paid to account";
  if (status === "PAYOUT_SUBMITTED") return "On its way";
  if (status === "STELLAR_CONFIRMED") return "Waiting for payout";
  if (status === "REFUND_PENDING") return "Refunding";
  return undefined;
}

export function TransactionsTable({
  items,
  bankShort,
  filtered = false,
}: {
  items: MerchantTxItem[];
  /** Short bank or e-wallet name (e.g. "GCash") for clear settled chips. */
  bankShort?: string;
  /** True when status or date filters are active on the Transactions page. */
  filtered?: boolean;
}) {
  if (items.length === 0) {
    return (
      <div className="tonal-card flex flex-col items-center gap-stack-md rounded-xl p-margin-desktop text-center text-body-md text-on-surface-variant">
        <p>{filtered ? "No payments match these filters." : "No transactions yet."}</p>
        {filtered && (
          <Link
            href="/merchant/transactions"
            className="inline-flex min-h-11 items-center rounded-full border-2 border-primary px-stack-md py-2 font-display text-body-md font-bold text-primary-ink hover:bg-primary/5"
          >
            Clear filters
          </Link>
        )}
      </div>
    );
  }

  return (
    <div className="tonal-card overflow-hidden rounded-xl">
      <div
        aria-hidden
        className="hidden bg-surface-container-low px-stack-md py-stack-md text-left text-label-md text-on-surface-variant md:grid md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,0.85fr)_11.5rem] md:items-center md:gap-stack-md"
      >
        <span>Customer</span>
        <span>Customer payment</span>
        <span>Payout (PHP)</span>
        <span className="text-right">Status</span>
      </div>

      <ul className="divide-y divide-outline-variant">
        {items.map((t) => {
          const when = formatDayTime(t.createdAt);
          const phpDisplay = displayPhp(dec(t.amountPhp));
          const settledDisplay = t.netSettledPhp ? displayPhp(dec(t.netSettledPhp)) : null;
          const paidOut = t.status === "SETTLED" && settledDisplay !== null;
          const shortCrypto = displayAssetShort(dec(t.amountAsset), t.asset);
          const failedOrRefunded =
            t.status === "FAILED" || t.status === "REFUNDED" || t.status === "REFUND_PENDING";

          return (
            <li
              key={t.id}
              className="flex flex-col gap-stack-sm px-stack-md py-stack-md transition-colors hover:bg-surface-container-low md:grid md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,0.85fr)_11.5rem] md:items-center md:gap-stack-md"
            >
              {/* Customer, time, reference & optional Stellar link */}
              <div className="flex items-start justify-between gap-stack-md md:block">
                <div className="min-w-0">
                  <p className="font-display text-body-md font-medium text-on-surface">
                    {t.customer}
                  </p>
                  <p className="text-body-sm text-on-surface-variant">{when}</p>
                  <p className="font-mono text-mono-data text-on-surface-variant">{t.reference}</p>
                </div>

                {/* Mobile-only right-aligned peso payout + status */}
                <div className="flex shrink-0 flex-col items-end text-right md:hidden">
                  <p
                    className={`whitespace-nowrap font-display text-body-lg font-bold tabular-nums ${paidOut ? "text-gain" : "text-on-surface"}`}
                  >
                    {paidOut && "+"}
                    {settledDisplay ?? (failedOrRefunded ? "Not paid out" : phpDisplay)}
                  </p>
                  <p
                    className="whitespace-nowrap font-mono text-mono-data tabular-nums text-on-surface-variant"
                    title={`${t.amountAsset} ${t.asset}`}
                  >
                    {shortCrypto}
                  </p>
                </div>
              </div>

              {/* Desktop-only Customer payment column */}
              <div className="hidden items-center gap-3 md:flex">
                <CoinLogo asset={t.asset} />
                <div>
                  <p
                    className="whitespace-nowrap font-mono text-mono-data font-semibold tabular-nums text-on-surface"
                    title={`${t.amountAsset} ${t.asset}`}
                  >
                    {shortCrypto}
                  </p>
                  <p className="whitespace-nowrap font-mono text-mono-data tabular-nums text-on-surface-variant">
                    {phpDisplay}
                  </p>
                </div>
              </div>

              {/* Desktop-only Payout column */}
              <div
                className={`hidden whitespace-nowrap font-mono text-body-md font-bold tabular-nums md:block ${paidOut ? "text-gain" : "text-on-surface"}`}
              >
                {paidOut && "+"}
                {settledDisplay ?? (failedOrRefunded ? "Not paid out" : "—")}
              </div>

              {/* Status + Stellar link row on mobile, status column on desktop */}
              <div className="flex flex-wrap items-center justify-between gap-stack-sm md:flex-col md:items-end md:gap-1">
                <StatusBadge status={t.status} label={shopStatusLabel(t.status, bankShort)} />
                {t.stellarTxUrl && (
                  <a
                    href={t.stellarTxUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-11 items-center gap-1 whitespace-nowrap rounded text-body-sm font-medium text-primary-ink underline-offset-2 hover:underline md:min-h-0"
                  >
                    View on Stellar
                    <Icon name="open_in_new" className="text-base" />
                    <span className="sr-only">
                      {` — payment ${t.reference} in the Stellar explorer (opens in a new tab)`}
                    </span>
                  </a>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
