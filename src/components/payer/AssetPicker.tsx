"use client";
import { useId } from "react";
import { clsx } from "clsx";
import { CoinLogo } from "@/components/ui";

export type AssetOption = {
  asset: string;
  /** Available balance, formatted for display (e.g. "12.50 USDC"). */
  balance?: string;
  /** About what the balance is worth, formatted for display (e.g. "≈ ₱640.12"). */
  worth?: string | null;
  /** False for an issued asset the wallet has no trustline to yet. */
  canReceive?: boolean;
  disabled?: boolean;
};

/**
 * Radio group for choosing the funding asset. Uses native radio inputs so the
 * group takes a single Tab stop and arrow keys switch between assets. Rendered
 * only when more than one asset is enabled.
 */
export function AssetPicker({
  options,
  value,
  onChange,
  label = "Pay with",
  busy,
}: {
  options: AssetOption[];
  value: string;
  onChange: (asset: string) => void;
  label?: string;
  busy?: boolean;
}) {
  const groupName = useId();
  if (options.length < 2) return null;

  return (
    <fieldset disabled={busy}>
      <legend className="text-label-md text-on-surface-variant">{label}</legend>
      <div
        role="radiogroup"
        aria-label={label}
        className="mt-stack-sm grid grid-cols-2 gap-stack-sm"
      >
        {options.map((opt) => {
          const selected = opt.asset === value;
          const isDisabled = Boolean(opt.disabled || busy);
          return (
            <label
              key={opt.asset}
              className={clsx(
                "flex min-h-11 min-w-0 flex-col items-start rounded-lg border-2 px-stack-md py-2 text-left transition-colors",
                isDisabled ? "cursor-default opacity-50" : "cursor-pointer",
                selected
                  ? "border-primary bg-primary/5"
                  : "border-outline-variant hover:border-primary/50",
              )}
            >
              <input
                type="radio"
                name={groupName}
                value={opt.asset}
                checked={selected}
                disabled={isDisabled}
                onChange={() => onChange(opt.asset)}
                className="sr-only"
              />
              <span className="flex items-center gap-stack-sm font-display text-body-md font-bold">
                <CoinLogo asset={opt.asset} className="h-6 w-6" />
                {opt.asset}
              </span>
              {opt.balance && (
                <span className="font-mono text-mono-data text-on-surface-variant">
                  {opt.balance}
                </span>
              )}
              {opt.worth && (
                <span className="text-body-sm text-on-surface-variant">{opt.worth}</span>
              )}
              {opt.canReceive === false && (
                <span className="text-body-sm text-on-surface-variant">Not turned on yet</span>
              )}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
