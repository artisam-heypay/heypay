import { StatusBadge } from "@/components/ui";
import type { PayerPaymentListItem } from "@/server/payer/data";
import { formatDayTime } from "@/lib/dates";
import { dec, displayAssetShort } from "@/lib/money";

/** Shortens "8.3300000 XLM" to "8.33 XLM" while preserving anything unparseable. */
function shortAssetDisplay(raw: string): string {
  const [num, code, extra] = raw.trim().split(/\s+/);
  if (!num || !code || extra) return raw;
  try {
    return displayAssetShort(dec(num), code);
  } catch {
    return raw;
  }
}

export function TransactionRow({
  item,
  onOpen,
  expanded,
}: {
  item: PayerPaymentListItem;
  onOpen: () => void;
  expanded?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-haspopup="dialog"
      aria-expanded={expanded ?? false}
      className="flex min-h-11 w-full items-center justify-between gap-stack-md py-stack-md text-left hover:bg-surface-container-high"
    >
      <div className="min-w-0">
        <p className="line-clamp-2 font-display text-body-md">{item.merchantName}</p>
        <p className="text-body-sm text-on-surface-variant">
          {item.merchantCity ? `${item.merchantCity} · ` : ""}
          {formatDayTime(item.createdAt)}
        </p>
        <div className="mt-1">
          <StatusBadge status={item.status} />
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-end text-right">
        <span
          className="whitespace-nowrap font-mono text-mono-data font-bold tabular-nums"
          title={item.amountAsset}
        >
          {shortAssetDisplay(item.amountAsset)}
        </span>
        <span className="whitespace-nowrap text-body-sm tabular-nums text-on-surface-variant">
          {item.amountPhp}
        </span>
      </div>
    </button>
  );
}
