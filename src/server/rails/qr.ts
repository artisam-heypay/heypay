// src/server/rails/qr.ts
//
// Which rail pays a QR Ph code no HeyPay merchant owns. Prices and the crypto
// deposit stay on the main rail either way; only the peso payout differs.
import "server-only";
import { dec, type Decimal } from "@/lib/money";
import { rail } from "@/server/rails";
import { mockQrRail } from "@/server/rails/mock";
import { paymongoQrRail } from "@/server/rails/paymongo";
import type { PayoutTracker, QrPayoutRail } from "@/server/rails/provider";

const DEFAULT_MAX_PHP = "5000";

function selectedQrRail(): QrPayoutRail | null {
  const name = (process.env.QR_PAYOUT_RAIL ?? "")
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .toLowerCase();
  if (name === "paymongo") return paymongoQrRail;
  if (name === "mock") return mockQrRail;
  return null;
}

/** Whether codes no merchant owns can be paid at all. Off until a rail is chosen. */
export function anyQrEnabled(): boolean {
  return selectedQrRail() !== null;
}

/** The most one payment to an unregistered code may be. */
export function unregisteredQrMaxPhp(): Decimal {
  return dec(process.env.UNREGISTERED_QR_MAX_PHP?.trim() || DEFAULT_MAX_PHP);
}

export function qrRail(): QrPayoutRail {
  const selected = selectedQrRail();
  if (!selected) throw new Error("QR_PAYOUT_RAIL is not set");
  return selected;
}

/** The rail holding a payment's payout: a payment with no merchant was paid by QR. */
export function payoutRailFor(payment: { merchantId: string | null }): PayoutTracker {
  return payment.merchantId ? rail : qrRail();
}
