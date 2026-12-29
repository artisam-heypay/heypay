// src/server/payments/code-payee.ts
//
// Who a scanned QR Ph code pays when it is quoted by the code itself: the HeyPay
// shop that owns it or, when none does, the account the code names.
import "server-only";
import { badRequest, notFound } from "@/lib/errors";
import { dec, Decimal, displayPhp } from "@/lib/money";
import { decodeQrph, type QrphDecoded } from "@/server/qrph/decode";
import { linkedToShop, resolveMerchant } from "@/server/qrph/resolve";
import { paysWithoutShop, UNREGISTERED_QR_MIN_PHP, unregisteredQrMaxPhp } from "@/server/rails/qr";
import { pilotLimits } from "./pilot-limits";

/** The holder of a code no shop owns, as the code names them. */
export type CodeRecipient = {
  name: string;
  city: string | null;
  /** The amount the code asks for, when it asks for one. */
  amountPhp: Decimal | null;
};

/** Who a payment pays, as stored on it. */
export type Payee =
  | { merchantId: string }
  | {
      merchantId: null;
      /** The code the payout is sent to. */
      qrphRaw: string;
      payeeName: string;
      payeeCity: string | null;
    };

/** Text from a code as it is shown, without the invisible characters that could disguise it. */
const shown = (text: string | undefined): string | null =>
  text?.replace(/\p{C}/gu, "").trim() || null;

/** The one amount a code can be paid, or null when the payer types it. */
function amountOn(decoded: QrphDecoded): Decimal | null {
  if (decoded.amountPhp === undefined) return null;
  const amount = /^\d{1,10}(\.\d{0,2})?$/.test(decoded.amountPhp) ? dec(decoded.amountPhp) : null;
  if (!amount?.greaterThan(0)) {
    throw badRequest("The amount on this QR Ph code cannot be paid. Ask for a new one.");
  }
  return amount;
}

/**
 * Who a code that resolves to no shop pays, or null when HeyPay does not pay it.
 * Throws when it would, but the code leaves out something the payout or the payer needs.
 */
export async function codeRecipient(decoded: QrphDecoded): Promise<CodeRecipient | null> {
  if (!paysWithoutShop(decoded.kind) || (await linkedToShop(decoded))) return null;
  const name = shown(decoded.merchantName);
  if (!name) throw badRequest("This QR Ph code does not say who it pays. Ask for a new one.");
  if (!decoded.bic || !decoded.account) {
    throw badRequest("This QR Ph code does not say which account it pays. Ask for a new one.");
  }
  return { name, city: shown(decoded.merchantCity), amountPhp: amountOn(decoded) };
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
  const fixed = amountOn(decoded);
  if (fixed && !fixed.equals(amountPhp)) {
    throw badRequest(`This QR Ph code is for ${displayPhp(fixed)} and no other amount.`);
  }
  const merchant = await resolveMerchant(decoded);
  if (merchant) return { merchantId: merchant.id };
  const recipient = await codeRecipient(decoded);
  if (!recipient) throw notFound("This shop can't take HeyPay right now.");
  if (amountPhp.lessThan(UNREGISTERED_QR_MIN_PHP)) {
    throw badRequest(
      `One payment to a QR code not registered with HeyPay must be at least ${displayPhp(UNREGISTERED_QR_MIN_PHP)}.`,
    );
  }
  const max = codeMaxPhp();
  if (amountPhp.greaterThan(max)) {
    throw badRequest(
      `One payment to a QR code not registered with HeyPay can be up to ${displayPhp(max)}.`,
    );
  }
  return {
    merchantId: null,
    // Its checksum as the standard writes it: some issuers print it in lowercase.
    qrphRaw: decoded.raw.slice(0, -4) + decoded.raw.slice(-4).toUpperCase(),
    payeeName: recipient.name,
    payeeCity: recipient.city,
  };
}
