import { clsx } from "clsx";
import { dec, displayPhp } from "@/lib/money";
import { Icon } from "./Icon";

/**
 * How much a peso value went up or down: "▲ +₱23.10 (1.2%)", green when it rose and
 * red when it fell. The sign and the arrow say it too, for anyone who cannot tell
 * the colours apart.
 */
export function PesoChange({
  change,
  value,
  chip = false,
  className,
}: {
  /** The change in PHP, signed: "23.10" or "-23.10". */
  change: string;
  /** What the value is now. With it, the change is also given as a percentage. */
  value?: string;
  /** On its own tinted chip, for a surface that is not white. */
  chip?: boolean;
  className?: string;
}) {
  const amount = dec(change);
  const flat = amount.isZero();
  const up = amount.greaterThan(0);
  const before = value === undefined ? null : dec(value).minus(amount);
  const percent = before?.greaterThan(0)
    ? amount.dividedBy(before).times(100).abs().toFixed(1)
    : null;

  return (
    <span
      data-testid="peso-change"
      data-direction={flat ? "flat" : up ? "up" : "down"}
      className={clsx(
        "inline-flex items-center gap-1 whitespace-nowrap font-semibold tabular-nums",
        flat ? "text-on-surface-variant" : up ? "text-gain" : "text-loss",
        chip && "rounded-full px-3 py-1",
        chip &&
          (flat ? "bg-surface-container-lowest" : up ? "bg-gain-container" : "bg-loss-container"),
        className,
      )}
    >
      {!flat && <Icon name={up ? "caret_up" : "caret_down"} filled className="text-[1.1em]" />}
      <span>
        {up && "+"}
        {displayPhp(amount)}
        {percent !== null && !flat && ` (${percent}%)`}
      </span>
    </span>
  );
}
