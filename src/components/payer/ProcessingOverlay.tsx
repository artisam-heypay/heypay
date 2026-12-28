"use client";
import { useId } from "react";
import Link from "next/link";
import { clsx } from "clsx";
import { Dialog, Icon } from "@/components/ui";
import { HeyPayLogo } from "@/components/ui/HeyPayLogo";
import { PAYMENT_STEPS, stepState } from "@/lib/payment-steps";
import type { PaymentStatus } from "@/generated/prisma/client";

/** The result screen's heading for a payment that did not reach the merchant. */
export const NOT_PAID_HEADING: Partial<Record<PaymentStatus, string>> = {
  FAILED: "Payment didn't go through",
  REFUND_PENDING: "Payment didn't go through",
  REFUNDED: "Payment refunded",
  CANCELLED: "Payment cancelled",
};

export function ProcessingOverlay({
  status,
  merchantName,
  amountPhpDisplay,
  failureReason,
  bankRefused = false,
  onMinimize,
  onDismiss,
  notice,
  expired = false,
}: {
  status: PaymentStatus;
  merchantName: string;
  amountPhpDisplay: string;
  /**
   * Why the payment could not be confirmed, written for the payer. Server-side
   * failure reasons are meant for admins and are not passed here.
   */
  failureReason?: string | null;
  /** The shop's bank refused the payout, which is why the shop was not paid. */
  bankRefused?: boolean;
  /** Shrinks the overlay while the payment is still running. */
  onMinimize?: () => void;
  /** The payer left a result screen through one of its links. */
  onDismiss?: () => void;
  /**
   * Shown under the steps while the payment is still running, and under the
   * reason of a failed payment whose crypto the payer has yet to take back.
   */
  notice?: React.ReactNode;
  /**
   * The escrow's deadline passed before the payment settled. It is no longer
   * shown as progressing: the payer can take their crypto back (see `notice`).
   */
  expired?: boolean;
}) {
  const headingId = useId();
  const settled = status === "SETTLED";
  const failed = NOT_PAID_HEADING[status] !== undefined;
  // Paying again before the last payment's money is back would spend money the
  // payer does not have yet.
  const refunding = status === "REFUND_PENDING";
  // The money is back: the shop was not paid, but nothing is wrong for the payer.
  const refunded = status === "REFUNDED";
  const canMinimize = !settled && !failed && Boolean(onMinimize);
  const notPaid = bankRefused
    ? `We couldn't pay ${merchantName}: their bank didn't accept the transfer.`
    : `We couldn't pay ${merchantName}.`;

  return (
    <Dialog
      labelledBy={headingId}
      locked={!canMinimize}
      onClose={() => {
        if (canMinimize) onMinimize?.();
      }}
      className="fixed inset-0 z-50 m-0 h-dvh w-screen max-h-none max-w-none border-0 bg-surface/95 p-0 text-on-surface backdrop-blur-md backdrop:bg-transparent"
    >
      <div
        aria-live="polite"
        className="relative flex min-h-full w-full flex-col items-center justify-center gap-stack-lg overflow-y-auto px-margin-mobile py-margin-desktop"
      >
        {settled ? (
          <>
            {/* The HeyPay mark with a check on its corner. */}
            <span className="relative">
              <HeyPayLogo size={88} className="drop-shadow-[0_10px_18px_rgba(29,27,26,0.14)]" />
              <span className="absolute -bottom-2 -right-2 flex h-9 w-9 items-center justify-center rounded-full bg-primary-ink text-white ring-4 ring-surface">
                <Icon name="check" className="text-[22px]" />
              </span>
            </span>
            <h2 id={headingId} className="flex max-w-md flex-col items-center gap-1 text-center">
              <span className="font-display text-[2.5rem] font-bold leading-tight tracking-[-0.02em] text-on-surface tabular-nums">
                {amountPhpDisplay}
              </span>{" "}
              <span className="text-body-lg text-on-surface-variant">
                sent to <span className="font-semibold text-on-surface">{merchantName}</span>
              </span>
            </h2>
            <Link
              href="/payer/transactions"
              onClick={onDismiss}
              className="inline-flex min-h-11 items-center gap-stack-sm rounded-full bg-primary px-margin-desktop py-4 font-display text-body-lg font-bold text-on-primary-container shadow-lg shadow-primary/20 transition-[filter] hover:brightness-110"
            >
              Done
            </Link>
          </>
        ) : failed ? (
          <>
            <Icon
              name={refunded ? "undo" : "error"}
              filled={!refunded}
              className={clsx("text-6xl", refunded ? "text-primary" : "text-error")}
            />
            <h2
              id={headingId}
              className={clsx(
                "text-center font-display text-headline-md",
                refunded ? "text-on-surface" : "text-error",
              )}
            >
              {NOT_PAID_HEADING[status]}
            </h2>
            <p className="max-w-sm text-center text-body-md text-on-surface-variant">
              {status === "CANCELLED"
                ? `You cancelled this payment. Nothing was sent to ${merchantName}.`
                : status === "FAILED"
                  ? (failureReason ?? notPaid)
                  : notPaid}
            </p>
            {/* A refund the payer takes back themselves is explained by the notice. */}
            {refunding && notice ? (
              <div className="w-full max-w-sm">{notice}</div>
            ) : refunding ? (
              <p className="max-w-sm text-center text-body-md font-bold text-on-surface">
                Your {amountPhpDisplay} is being returned to your wallet.
              </p>
            ) : status === "REFUNDED" ? (
              <p className="max-w-sm text-center text-body-md font-bold text-on-surface">
                Your {amountPhpDisplay} is back in your wallet.
              </p>
            ) : status === "FAILED" ? (
              <p className="max-w-sm text-center text-body-md font-bold text-on-surface">
                Your {amountPhpDisplay} is still in your wallet.
              </p>
            ) : null}
            <div className="flex flex-wrap justify-center gap-stack-md">
              <Link
                href="/payer/dashboard"
                onClick={onDismiss}
                className="inline-flex min-h-11 items-center rounded-full border-2 border-primary px-stack-lg py-3 font-display font-bold text-primary-ink hover:bg-primary/5"
              >
                Back
              </Link>
              {!refunding && (
                <Link
                  href="/payer/scan"
                  onClick={onDismiss}
                  className="inline-flex min-h-11 items-center rounded-full bg-primary px-stack-lg py-3 font-display font-bold text-on-primary"
                >
                  Pay again
                </Link>
              )}
            </div>
          </>
        ) : expired ? (
          <>
            <Icon name="error" filled className="text-6xl text-error" />
            <h2
              id={headingId}
              role="alert"
              className="text-center font-display text-headline-md text-error"
            >
              Payment not completed in time
            </h2>
            <p className="max-w-sm text-center text-body-md text-on-surface-variant">
              The merchant was not paid within the time limit, so this payment can&apos;t proceed.
              Take your money back below.
            </p>
          </>
        ) : (
          <>
            <div className="relative h-20 w-20">
              <div className="absolute inset-0 animate-spin rounded-full border-4 border-surface-container-high border-t-primary" />
              <div className="absolute inset-2 animate-pulse-ring rounded-full border-2 border-primary/40" />
            </div>
            <div className="flex max-w-sm flex-col items-center gap-1 text-center">
              <h2 id={headingId} className="font-display text-headline-md">
                Processing payment…
              </h2>
              <p className="font-display text-body-lg font-semibold text-on-surface tabular-nums">
                {amountPhpDisplay} to {merchantName}
              </p>
              <p className="text-body-sm text-on-surface-variant">
                You can leave this screen. The payment keeps going.
              </p>
            </div>
          </>
        )}

        {canMinimize && (
          <button
            type="button"
            onClick={onMinimize}
            className="absolute right-margin-mobile top-margin-mobile inline-flex min-h-11 items-center gap-1 rounded-full px-stack-md text-body-md text-on-surface-variant hover:bg-surface-container-high"
          >
            <Icon name="close_fullscreen" />
            Minimize
          </button>
        )}

        {!settled && !failed && (
          <ul className="flex w-full max-w-sm flex-col gap-stack-sm">
            {PAYMENT_STEPS.map((step) => {
              const s = stepState(step.key, status);
              return (
                <li key={step.key} className="flex items-center gap-stack-sm">
                  <Icon
                    name={
                      s === "done"
                        ? "check_circle"
                        : s === "active"
                          ? expired
                            ? "cancel"
                            : "sync"
                          : "radio_button_unchecked"
                    }
                    filled={s === "done"}
                    className={clsx(
                      s === "done" && "text-primary",
                      s === "active" && (expired ? "text-error" : "animate-pulse text-secondary"),
                      s === "todo" && "text-outline",
                    )}
                  />
                  <span
                    className={clsx(
                      "text-body-md",
                      s === "todo" ? "text-on-surface-variant" : "font-medium text-on-surface",
                    )}
                  >
                    {step.label}
                  </span>
                </li>
              );
            })}
          </ul>
        )}

        {!settled && !failed && notice && <div className="w-full max-w-sm">{notice}</div>}
      </div>
    </Dialog>
  );
}
