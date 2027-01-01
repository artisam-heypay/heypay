// src/server/rails/qr.ts
//
// Which rail pays a QR Ph code no HeyPay merchant owns. Prices and the crypto
// deposit stay on the main rail either way; only the peso payout differs.
import "server-only";
import { dec, type Decimal } from "@/lib/money";
import { pesoSetting } from "@/server/peso-setting";
import type { QrphDecoded } from "@/server/qrph/decode";
import { rail } from "@/server/rails";
import { mockProvider, mockQrRail } from "@/server/rails/mock";
import { assertPaymongoKey, paymongoProvider, paymongoQrRail } from "@/server/rails/paymongo";
import type { PayoutTracker, QrPayoutRail } from "@/server/rails/provider";
import { isMainnet } from "@/server/stellar/horizon";

/**
 * The codes HeyPay pays when no shop owns them. A store's code keeps the "Merchant not
 * registered" answer until M2-D3 week 3 (#313), which adds "store" here.
 */
const PAYABLE_KINDS: readonly QrphDecoded["kind"][] = ["personal"];

const DEFAULT_MAX_PHP = "5000";

/**
 * The least one payment to such a code may be. PayMongo refused a transfer of 1 peso to
 * a personal code (AC06) and paid one of 10, and states no minimum of its own. Refused
 * later, the payer's crypto would make the trip to the escrow and back for nothing.
 */
export const UNREGISTERED_QR_MIN_PHP: Decimal = dec("10");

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

/** Whether HeyPay pays this kind of code when no shop owns it. */
export function paysWithoutShop(kind: QrphDecoded["kind"]): boolean {
  return PAYABLE_KINDS.includes(kind) && anyQrEnabled();
}

/** The most one payment to an unregistered code may be. */
export function unregisteredQrMaxPhp(): Decimal {
  return pesoSetting("UNREGISTERED_QR_MAX_PHP") ?? dec(DEFAULT_MAX_PHP);
}

/**
 * The rail that pays a code. `alreadyAsked` is a payout an earlier run asked for whose
 * answer was lost. It may have been paid, so it is asked about again even after
 * QR_PAYOUT_RAIL was cleared, on the QR side of the main rail.
 */
export function qrRail({ alreadyAsked = false } = {}): QrPayoutRail {
  const selected = selectedQrRail();
  if (selected) return selected;
  if (alreadyAsked && rail === paymongoProvider) return paymongoQrRail;
  if (alreadyAsked && rail === mockProvider) return mockQrRail;
  throw new Error("QR_PAYOUT_RAIL is not set");
}

/**
 * The rail holding a payment's payout: a payment with no merchant was paid by QR.
 * Clearing QR_PAYOUT_RAIL stops new payments, not the payouts already sent, so those
 * are then followed on the main rail: PayMongo reads any transfer by its id.
 */
export function payoutRailFor(payment: { merchantId: string | null }): PayoutTracker {
  return payment.merchantId ? rail : (selectedQrRail() ?? rail);
}
