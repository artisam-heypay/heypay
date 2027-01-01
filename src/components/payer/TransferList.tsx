"use client";
import { useState } from "react";
import type { PayerTransferListItem } from "@/server/payer/send";
import { formatDay, formatDayTime } from "@/lib/dates";
import { Badge, Notice } from "@/components/ui";

type LoadMore = (
  cursor: string,
) => Promise<{ items: PayerTransferListItem[]; nextCursor?: string }>;

function shortAddress(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

/**
 * The payer's outgoing sends: amount, shortened address, date, optional memo,
 * and either a link to Stellar Expert or an inline "Checking" status for an
 * unconfirmed transfer.
 */
export function TransferList({
  initial,
  initialCursor,
  loadMore,
  dateFormat = "day",
}: {
  initial: PayerTransferListItem[];
  initialCursor?: string;
  /** Omit on compact lists (such as Recent sends on /payer/send) to follow server refreshes. */
  loadMore?: LoadMore;
  dateFormat?: "day" | "dayTime";
}) {
  const [extra, setExtra] = useState<PayerTransferListItem[]>([]);
  const [cursor, setCursor] = useState<string | undefined>(initialCursor);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Dedupe by id in case a refresh prepends an item that was also loaded below.
  const seen = new Set(initial.map((item) => item.id));
  const items = loadMore ? [...initial, ...extra.filter((item) => !seen.has(item.id))] : initial;

  async function more() {
    if (!cursor || !loadMore) return;
    setBusy(true);
    setLoadError(null);
    try {
      const res = await loadMore(cursor);
      setExtra((prev) => [...prev, ...res.items]);
      setCursor(res.nextCursor);
    } catch {
      setLoadError("Couldn't load more. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (items.length === 0) {
    return (
      <p className="text-body-md text-on-surface-variant">
        Nothing sent yet. Your sends will show here.
      </p>
    );
  }

  const formatDate = dateFormat === "dayTime" ? formatDayTime : formatDay;

  return (
    <>
      <ul className="divide-y divide-outline-variant">
        {items.map((item) => (
          <li
            key={item.id}
            className="flex flex-wrap items-center justify-between gap-x-stack-md gap-y-1 py-stack-md"
          >
            <div className="min-w-0">
              <p className="font-mono text-mono-data">
                <span>{item.amount}</span>
                <span className="font-sans text-on-surface-variant"> to </span>
                <span title={item.destination}>{shortAddress(item.destination)}</span>
              </p>
              <p className="text-body-sm text-on-surface-variant">{formatDate(item.createdAt)}</p>
              {item.memo && (
                <p className="truncate text-body-sm text-on-surface-variant">Memo: {item.memo}</p>
              )}
            </div>
            {item.txUrl ? (
              <a
                href={item.txUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center rounded text-body-sm font-medium text-primary-ink underline"
              >
                View transaction
              </a>
            ) : (
              <Badge tone="pending">Checking</Badge>
            )}
          </li>
        ))}
      </ul>

      {loadError && (
        <div className="mt-stack-md">
          <Notice tone="error">{loadError}</Notice>
        </div>
      )}

      {loadMore && cursor && (
        <button
          type="button"
          onClick={more}
          aria-busy={busy || undefined}
          className="mt-stack-md inline-flex min-h-11 items-center justify-center rounded-full border-2 border-primary px-stack-lg py-3 font-display font-bold text-primary-ink hover:bg-primary/5 disabled:opacity-60"
          disabled={busy}
        >
          {busy ? "Loading…" : "Load more"}
        </button>
      )}
    </>
  );
}
