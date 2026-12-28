"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Icon } from "@/components/ui";

const STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: "", label: "All statuses" },
  { value: "SETTLED", label: "Paid to account" },
  { value: "PAYOUT_SUBMITTED", label: "On its way" },
  { value: "STELLAR_CONFIRMED", label: "Waiting for payout" },
  { value: "REFUND_PENDING", label: "Refunding" },
  { value: "REFUNDED", label: "Refunded" },
  { value: "FAILED", label: "Failed" },
];

export function TransactionFilters({
  status,
  from,
  to,
}: {
  status?: string;
  from?: string;
  to?: string;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const hasFilter = Boolean(status || from || to);

  function update(key: string, value: string) {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    next.delete("cursor");
    router.push(`/merchant/transactions?${next.toString()}`);
  }

  return (
    <form className="grid grid-cols-2 gap-stack-sm sm:flex sm:flex-wrap sm:items-end sm:gap-stack-md">
      <label className="col-span-2 flex flex-col gap-1 text-label-md uppercase text-on-surface-variant sm:col-span-1">
        Status
        <select
          value={status ?? ""}
          onChange={(e) => update("status", e.target.value)}
          className="min-h-11 w-full rounded-lg border border-outline bg-surface-container-lowest px-stack-md text-body-md text-on-surface"
        >
          {STATUS_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-label-md uppercase text-on-surface-variant">
        From
        <input
          type="date"
          value={from ?? ""}
          onChange={(e) => update("from", e.target.value)}
          className="min-h-11 w-full rounded-lg border border-outline bg-surface-container-lowest px-stack-sm text-body-md sm:px-stack-md"
        />
      </label>
      <label className="flex flex-col gap-1 text-label-md uppercase text-on-surface-variant">
        To
        <input
          type="date"
          value={to ?? ""}
          onChange={(e) => update("to", e.target.value)}
          className="min-h-11 w-full rounded-lg border border-outline bg-surface-container-lowest px-stack-sm text-body-md sm:px-stack-md"
        />
      </label>
      <div className="col-span-2 flex flex-wrap items-center gap-stack-sm sm:col-span-1 sm:ml-auto">
        {hasFilter && (
          <Link
            href="/merchant/transactions"
            className="inline-flex min-h-11 items-center rounded-full px-stack-md py-2 font-display text-body-sm font-bold text-primary-ink hover:bg-primary/5"
          >
            Clear filters
          </Link>
        )}
        <a
          href={`/api/merchant/transactions/export?${params.toString()}`}
          className="inline-flex min-h-11 items-center gap-stack-sm whitespace-nowrap rounded-full border-2 border-primary px-stack-md py-2 font-display text-body-md font-bold text-primary-ink hover:bg-primary/5"
        >
          <Icon name="download" />
          Export CSV
        </a>
      </div>
    </form>
  );
}
