"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Icon, Notice } from "@/components/ui";
import { formatDay } from "@/lib/dates";
import { TransactionRow } from "./TransactionRow";
import { TransactionDrawer } from "./TransactionDrawer";
import type { PayerPaymentListItem } from "@/server/payer/data";

type LoadMore = (cursor: string) => Promise<{ items: PayerPaymentListItem[]; nextCursor?: string }>;

/** Merges server-refreshed head rows with any older paginated rows already loaded. */
function mergeItems(
  fresh: PayerPaymentListItem[],
  current: PayerPaymentListItem[],
): PayerPaymentListItem[] {
  const seen = new Set(fresh.map((i) => i.id));
  return [...fresh, ...current.filter((i) => !seen.has(i.id))];
}

export function TransactionList({
  initial,
  initialCursor,
  loadMore,
}: {
  initial: PayerPaymentListItem[];
  initialCursor?: string;
  loadMore: LoadMore;
}) {
  const [items, setItems] = useState(initial);
  const [cursor, setCursor] = useState<string | undefined>(initialCursor);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    setItems((prev) => mergeItems(initial, prev));
  }, [initial]);

  async function more() {
    if (!cursor) return;
    setBusy(true);
    setLoadError(null);
    try {
      const res = await loadMore(cursor);
      setItems((prev) => {
        const seen = new Set(prev.map((i) => i.id));
        return [...prev, ...res.items.filter((i) => !seen.has(i.id))];
      });
      setCursor(res.nextCursor);
    } catch {
      setLoadError("Couldn't load more. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center gap-stack-md py-stack-lg text-center">
        <Icon name="history" className="text-4xl text-on-surface-variant" />
        <p className="text-body-md text-on-surface-variant">No transactions yet</p>
        <Link
          href="/payer/scan"
          className="inline-flex min-h-11 items-center gap-stack-sm rounded-full bg-primary px-stack-lg py-3 font-display font-bold text-on-primary"
        >
          Scan to Pay
          <Icon name="qr_code_scanner" />
        </Link>
      </div>
    );
  }

  // Group payments under Philippine-time day headings so repeat visits are easy to scan.
  const groups: { day: string; rows: PayerPaymentListItem[] }[] = [];
  for (const item of items) {
    const day = formatDay(item.createdAt);
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.rows.push(item);
    else groups.push({ day, rows: [item] });
  }

  return (
    <>
      <div className="flex flex-col gap-stack-md">
        {groups.map((group) => (
          <div key={group.day}>
            <p className="pb-1 text-label-md uppercase text-on-surface-variant">{group.day}</p>
            <ul className="divide-y divide-outline-variant">
              {group.rows.map((item) => (
                <li key={item.id}>
                  <TransactionRow
                    item={item}
                    expanded={openId === item.id}
                    onOpen={() => setOpenId(item.id)}
                  />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      {loadError && (
        <div className="mt-stack-md">
          <Notice tone="error">{loadError}</Notice>
        </div>
      )}

      {cursor && (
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

      {openId && <TransactionDrawer paymentId={openId} onClose={() => setOpenId(null)} />}
    </>
  );
}
