// src/server/payments/code-payee.ts
//
// Who a scanned QR Ph code pays when it is quoted by the code itself: the HeyPay
// shop that owns it or, when none does, the account the code names.
import "server-only";
import { badRequest, notFound } from "@/lib/errors";
import { dec, Decimal, displayPhp } from "@/lib/money";
import { db } from "@/server/db";
import { decodeQrph, withStandardCrc, type QrphDecoded } from "@/server/qrph/decode";
import { linkedToShop, resolveMerchant } from "@/server/qrph/resolve";
import { getBankName } from "@/server/merchant/banks";
import { bankCodeForBic } from "@/server/rails/paymongo-channels";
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

/**
 * Text from a code as it is shown, without the invisible characters that could disguise
 * it. Null when no letter or digit is left: it would look like no text at all.
 */
function shown(text: string | undefined): string | null {
  const visible = text?.replace(/[\p{C}\p{Default_Ignorable_Code_Point}]/gu, "").trim();
  return visible && /[\p{L}\p{N}]/u.test(visible) ? visible : null;
}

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
  if (!decoded.wellFormed) {
    throw badRequest("This QR Ph code is missing something it needs. Ask for a new one.");
  }
  const name = shown(decoded.merchantName);
  if (!name) throw badRequest("This QR Ph code does not say who it pays. Ask for a new one.");
  // An account with a space or a dash in it could be a shop's, written another way.
  if (!decoded.bic || !/^[A-Za-z0-9]+$/.test(decoded.account ?? "")) {
    throw badRequest("This QR Ph code does not say which account it pays. Ask for a new one.");
  }
  return { name, city: shown(decoded.merchantCity), amountPhp: amountOn(decoded) };
}

/**
 * The account a code pays, as the payer can compare it: "GCash account ending in 1234".
 * Two people can share a name, and only this tells their codes apart.
 */
export function accountOfCode(raw: string): string | null {
  let decoded: QrphDecoded;
  try {
    decoded = decodeQrph(raw);
  } catch {
    return null;
  }
  const { bic, account } = decoded;
  if (!bic || !account) return null;
  const bank = bankCodeForBic(bic);
  return `${(bank && getBankName(bank)) ?? bic} account ending in ${account.slice(-4)}`;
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
  // Paid as an ordinary payment, a store's order would stay unpaid.
  if (decoded.checkoutId && (await db.checkout.count({ where: { id: decoded.checkoutId } })) > 0) {
    throw badRequest("This QR Ph code is for an order at a store. Scan it again to pay the order.");
  }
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
    qrphRaw: withStandardCrc(decoded.raw),
    payeeName: recipient.name,
    payeeCity: recipient.city,
  };
}
