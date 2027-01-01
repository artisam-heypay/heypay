import type { PaymentStatus } from "@/generated/prisma/client";

export type StatusTone = "settled" | "pending" | "failed" | "neutral";

const LABELS: Record<PaymentStatus, string> = {
  CREATED: "Created",
  QUOTED: "Quoted",
  AUTHORIZED: "Authorized",
  STELLAR_SUBMITTED: "Submitting",
  STELLAR_CONFIRMED: "Confirmed",
  // Legacy PDAX states, still present in older payment history.
  PDAX_TRADING: "Pending Trade",
  PDAX_TRADED: "Traded",
  PAYOUT_SUBMITTED: "Paying Out",
  SETTLED: "Settled",
  FAILED: "Failed",
  REFUND_PENDING: "Refunding",
  REFUNDED: "Refunded",
  CANCELLED: "Cancelled",
};

/**
 * A payment in one of these never took any money: a price the payer did not
 * confirm, or one they called off, for example by picking another coin. Payer
 * and shop lists leave them out; admins still see them.
 */
export const NEVER_PAID: PaymentStatus[] = ["CREATED", "QUOTED", "CANCELLED"];

/** The failure reason recorded when the shop's bank refuses a payout. Admins read it. */
export function payoutFailedReason(payoutRef: string, code: string | null | undefined): string {
  return `Payout ${payoutRef} failed: ${code ?? "unknown reason"}`;
}

/** Whether a payment's failure reason says the shop's bank refused the payout. */
export function bankRefusedPayout(failureReason: string | null | undefined): boolean {
  return /^Payout \S+ failed: /.test(failureReason ?? "");
}

/**
 * Prefix stamped onto `Payment.failureReason` when a payment is held for
 * manual operator reconciliation. Visible to admins, hidden from payers.
 */
export const MANUAL_REVIEW_FAILURE_PREFIX = "manual_review:";

/** Why "not paid" is refused until an admin says they looked at the payout provider. */
export const PAYOUT_NOT_CHECKED_REASON = "payout_not_checked";

/**
 * PayMongo allows up to 20 minutes for an InstaPay transfer before advising
 * operators to contact support with the transfer id. Past this mark, HeyPay
 * raises a single alert and surfaces the payment in the admin overview while
 * keeping status checks running (never resending or refunding while pending).
 */
export const PAYOUT_PENDING_ALERT_MS = 20 * 60_000;
export const PAYOUT_PENDING_TOO_LONG_ACTION = "payment.payout_pending_too_long";

export function isManualReviewFailureReason(reason: string | null | undefined): boolean {
  return typeof reason === "string" && reason.startsWith(MANUAL_REVIEW_FAILURE_PREFIX);
}

export function statusLabel(s: PaymentStatus | string): string {
  return LABELS[s as PaymentStatus] ?? String(s);
}

export function statusTone(s: PaymentStatus | string): StatusTone {
  if (s === "SETTLED") return "settled";
  if (s === "FAILED") return "failed";
  if (s === "CREATED" || s === "QUOTED" || s === "CANCELLED" || s === "REFUNDED") return "neutral";
  return "pending";
}
