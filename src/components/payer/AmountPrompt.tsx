"use client";
import { useState, type FormEvent, type ReactNode } from "react";
import { clsx } from "clsx";
import { Button } from "@/components/ui";
import { dec, Decimal } from "@/lib/money";

// PHP carries centavos.
const AMOUNT_PATTERN = /^\d+(\.\d{1,2})?$/;

/** Round amounts to tap instead of typing. */
const QUICK_AMOUNTS = ["50", "100", "200", "500"];

/** Strips currency symbol, commas and spaces so "₱1,200" parses as "1200". */
function cleanAmount(raw: string): string {
  return raw.replace(/[₱,\s]/g, "");
}

/** Parses the typed amount, or null while it is empty or not a positive number. */
function parseAmount(value: string): Decimal | null {
  const cleaned = cleanAmount(value);
  if (!/^\d*\.?\d+$|^\d+\.$/.test(cleaned)) return null;
  const d = dec(cleaned);
  return d.greaterThan(0) ? d : null;
}

/**
 * Asks for the amount of a QR code that carries none. The shop is paid in
 * pesos, so pesos are all that is asked for here: which asset pays for it, and
 * how much of that asset, are on the confirm step.
 */
export function AmountPrompt({
  onSubmit,
  busy = false,
  initial = "",
  refusal,
  maxPhp = null,
}: {
  onSubmit: (amountPhp: string) => void;
  /** The payment is being priced: the amount stays on screen and cannot change. */
  busy?: boolean;
  /** The amount already typed, for a payer who comes back to change it. */
  initial?: string;
  /** Why the last amount could not be paid. */
  refusal?: ReactNode;
  /** The most one payment can be: no quick amount goes over it. */
  maxPhp?: string | null;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);

  const quickAmounts = QUICK_AMOUNTS.filter((php) => !maxPhp || dec(php).lessThanOrEqualTo(maxPhp));

  function submit(e: FormEvent) {
    e.preventDefault();
    const cleaned = cleanAmount(value);
    const amount = parseAmount(cleaned);
    if (amount === null) {
      setError("Enter an amount greater than zero.");
      return;
    }
    if (!AMOUNT_PATTERN.test(cleaned)) {
      setError("Use at most 2 decimal places.");
      return;
    }
    setError(null);
    onSubmit(amount.toFixed(2));
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-stack-md">
      <div className="flex flex-col gap-stack-sm">
        <label htmlFor="pay-amount" className="text-body-md font-medium">
          Amount to pay (PHP)
        </label>
        <div
          className={`flex items-center gap-stack-sm rounded-lg border bg-surface-container-lowest px-stack-md focus-within:ring-2 ${
            error
              ? "border-error focus-within:ring-error"
              : "border-outline focus-within:border-focus focus-within:ring-focus"
          }`}
        >
          <span
            aria-hidden
            className="font-display text-headline-lg-mobile text-on-surface-variant tall:text-4xl tall:font-bold lg:text-6xl lg:font-bold"
          >
            ₱
          </span>
          <input
            id="pay-amount"
            inputMode="decimal"
            enterKeyHint="next"
            autoComplete="off"
            // The one thing to do on this step, reached by scanning a code.
            autoFocus
            readOnly={busy}
            value={value}
            onChange={(e) => {
              setValue(e.target.value.trim());
              setError(null);
            }}
            placeholder="0.00"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "pay-amount-error" : "pay-amount-hint"}
            className="min-h-14 w-full min-w-0 bg-transparent font-display text-headline-lg-mobile tabular-nums text-on-surface outline-none placeholder:text-on-surface-variant tall:min-h-20 tall:text-4xl tall:font-bold lg:min-h-28 lg:text-6xl lg:font-bold"
          />
        </div>
        {error ? (
          <p id="pay-amount-error" role="alert" className="text-body-sm text-error">
            {error}
          </p>
        ) : (
          <p id="pay-amount-hint" className="text-body-sm text-on-surface-variant">
            The crypto amount and the exact rate are shown on the next step.
          </p>
        )}
      </div>
      {quickAmounts.length > 0 && (
        <div role="group" aria-label="Quick amounts" className="flex flex-wrap gap-stack-sm">
          {quickAmounts.map((php) => {
            const picked = parseAmount(value)?.equals(php) ?? false;
            return (
              <button
                key={php}
                type="button"
                aria-pressed={picked}
                disabled={busy}
                onClick={() => {
                  setValue(php);
                  setError(null);
                }}
                className={clsx(
                  "min-h-11 flex-1 rounded-full border-2 px-stack-md font-display text-body-md font-bold tabular-nums transition-colors disabled:opacity-60 lg:min-h-14 lg:text-body-lg",
                  picked
                    ? "border-primary bg-primary-container text-on-primary-container"
                    : "border-outline-variant bg-surface-container-lowest text-primary-ink hover:border-primary",
                )}
              >
                ₱{php}
              </button>
            );
          })}
        </div>
      )}
      {!busy && !error && refusal}
      <Button type="submit" loading={busy} trailingIcon="arrow_forward">
        {busy ? "Getting the price…" : "Continue"}
      </Button>
    </form>
  );
}
