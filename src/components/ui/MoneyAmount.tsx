import { clsx } from "clsx";
import { type Decimal, displayAsset, displayAssetShort, displayPhp } from "@/lib/money";

export function MoneyAmount({
  xlm,
  asset = "XLM",
  php,
  size = "md",
  phpPrefix = "≈",
  short = false,
}: {
  /** Crypto amount, denominated in `asset`. */
  xlm: Decimal;
  asset?: string;
  /** Null when no rate is available — better to show nothing than a false ₱0.00. */
  php: Decimal | null;
  size?: "display" | "md" | "row";
  /** Empty for a peso amount that is exact, such as what a shop was paid. */
  phpPrefix?: string;
  /** Two decimals, for a list. The rest shows on hover and on the payment itself. */
  short?: boolean;
}) {
  const cryptoCls =
    size === "display"
      ? "text-headline-lg text-primary-ink sm:text-display-lg"
      : size === "row"
        ? "whitespace-nowrap text-mono-data font-bold"
        : "text-headline-md text-primary-ink font-mono";
  const phpCls =
    size === "display"
      ? "text-headline-md text-on-surface-variant"
      : "whitespace-nowrap text-body-sm text-on-surface-variant";
  return (
    <div className={clsx("flex shrink-0 flex-col", size === "row" && "items-end text-right")}>
      <span
        className={clsx("font-mono", cryptoCls)}
        title={short ? displayAsset(xlm, asset) : undefined}
      >
        {short ? displayAssetShort(xlm, asset) : displayAsset(xlm, asset)}
      </span>
      {php !== null && (
        <span className={phpCls}>
          {phpPrefix && `${phpPrefix} `}
          {displayPhp(php)}
        </span>
      )}
    </div>
  );
}
