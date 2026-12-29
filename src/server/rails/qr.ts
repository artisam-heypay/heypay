// src/server/rails/qr.ts
//
// Which rail pays a QR Ph code no HeyPay merchant owns. Prices and the crypto
// deposit stay on the main rail either way; only the peso payout differs.
import "server-only";
import { dec, type Decimal } from "@/lib/money";
import { rail } from "@/server/rails";
import { mockQrRail } from "@/server/rails/mock";
import { assertPaymongoKey, paymongoQrRail } from "@/server/rails/paymongo";
import type { PayoutTracker, QrPayoutRail } from "@/server/rails/provider";
import { isMainnet } from "@/server/stellar/horizon";

const DEFAULT_MAX_PHP = "5000";

function selectedQrRail(): QrPayoutRail | null {
  const name = (process.env.QR_PAYOUT_RAIL ?? "")
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .toLowerCase();
  if (name === "paymongo") {
    if (process.env.NEXT_PHASE !== "phase-production-build") {
      assertPaymongoKey(process.env.PAYMONGO_SECRET_KEY?.trim() ?? "");
    }
    return paymongoQrRail;
  }
  if (name === "mock") {
    if (isMainnet()) {
      throw new Error("QR_PAYOUT_RAIL=mock is not permitted on Stellar mainnet");
    }
    return mockQrRail;
  }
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

/**
 * The rail holding a payment's payout: a payment with no merchant was paid by QR.
 * Clearing QR_PAYOUT_RAIL stops new payments, not the payouts already sent, so those
 * are then followed on the main rail: PayMongo reads any transfer by its id.
 */
export function payoutRailFor(payment: { merchantId: string | null }): PayoutTracker {
  return payment.merchantId ? rail : (selectedQrRail() ?? rail);
}
