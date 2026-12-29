// src/server/payments/code-payee.ts
//
// Who a scanned QR Ph code pays when it is quoted by the code itself: the HeyPay
// shop that owns it or, when none does, the account the code names.
import "server-only";
import { badRequest, notFound } from "@/lib/errors";
import { dec, Decimal, displayPhp } from "@/lib/money";
import { decodeQrph, type QrphDecoded } from "@/server/qrph/decode";
import { resolveMerchant } from "@/server/qrph/resolve";
import { anyQrEnabled, unregisteredQrMaxPhp } from "@/server/rails/qr";
import { pilotLimits } from "./pilot-limits";

/** The holder of a code no shop owns, as the code names them. */
export type CodeRecipient = { name: string | null; city: string | null };

/** Who a payment pays, as stored on it. */
export type Payee =
  | { merchantId: string }
  | {
      merchantId: null;
      /** The code the payout is sent to. */
      qrphRaw: string;
      payeeName: string | null;
      payeeCity: string | null;
    };

/** Who a code no shop owns pays, or null when HeyPay does not pay such codes. */
export function codeRecipient(decoded: QrphDecoded): CodeRecipient | null {
  if (!anyQrEnabled()) return null;
  return { name: decoded.merchantName ?? null, city: decoded.merchantCity ?? null };
}

/** The most one payment to a code no shop owns can be: its own cap or the pilot's, the lower. */
export function codeMaxPhp(): Decimal {
  const max = unregisteredQrMaxPhp();
  return Decimal.min(max, pilotLimits().perPayment ?? max);
}

/**
 * Who paying `amountPhp` to a scanned code pays. The code is read again here: what
 * the browser says about it is not trusted.
 */
export async function payeeOfCode(raw: string, amountPhp: Decimal): Promise<Payee> {
  const decoded = decodeQrph(raw);
  if (decoded.amountPhp && !dec(decoded.amountPhp).equals(amountPhp)) {
    throw badRequest("The amount must match the one on the QR code.");
  }
  const merchant = await resolveMerchant(decoded);
  if (merchant) return { merchantId: merchant.id };
  const recipient = codeRecipient(decoded);
  if (!recipient) throw notFound("This shop can't take HeyPay right now.");
  const max = codeMaxPhp();
  if (amountPhp.greaterThan(max)) {
    throw badRequest(
      `One payment to a QR code not registered with HeyPay can be up to ${displayPhp(max)}.`,
    );
  }
  return {
    merchantId: null,
    qrphRaw: decoded.raw,
    payeeName: recipient.name,
    payeeCity: recipient.city,
  };
}
