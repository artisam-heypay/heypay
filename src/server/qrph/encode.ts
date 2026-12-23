// src/server/qrph/encode.ts
//
// A merchant's own QR Ph code with a peso amount and a checkout id filled in.
import "server-only";
import { formatPhp, type Decimal } from "@/lib/money";
import { crc16ccitt } from "./crc";
import { parseTemplate, parseTlv } from "./tlv";

/** A checkout id, as it sits in the reference label (tag 62, subtag 05; 25 characters at most). */
const CHECKOUT_ID = /^chk_[0-9a-f]{20}$/;

const field = (tag: string, value: string): string => {
  if (value.length > 99) throw new Error(`QR tag ${tag} is too long`);
  return `${tag}${String(value.length).padStart(2, "0")}${value}`;
};

/** Tag 62 with the checkout id as its reference label, keeping what else it held if that fits. */
function additionalData(current: string | undefined, checkoutId: string): string {
  const own = field("05", checkoutId);
  if (!current) return own;
  try {
    const kept = parseTlv(current)
      .filter((n) => n.tag !== "05")
      .map((n) => field(n.tag, n.value))
      .join("");
    return kept.length + own.length <= 99 ? kept + own : own;
  } catch {
    return own;
  }
}

/** Throws when `merchantRaw` is not a readable QR Ph code. */
export function encodeCheckoutQr(
  merchantRaw: string,
  checkout: { id: string; amountPhp: Decimal },
): string {
  const nodes = parseTlv(merchantRaw.trim());
  if (nodes[0]?.tag !== "00") throw new Error("QR code does not start with tag 00");
  const values = new Map(nodes.map((n) => [n.tag, n.value]));
  values.delete("63");
  values.set("01", "12"); // made for one payment
  values.set("54", formatPhp(checkout.amountPhp));
  values.set("62", additionalData(values.get("62"), checkout.id));
  const body =
    [...values.entries()]
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([tag, value]) => field(tag, value))
      .join("") + "6304";
  return body + crc16ccitt(body);
}

/** The checkout id in a code's additional data (tag 62), if HeyPay put one there. */
export function checkoutIdIn(additional: string | undefined): string | undefined {
  if (!additional) return undefined;
  try {
    const label = parseTemplate(additional)["05"];
    return label && CHECKOUT_ID.test(label) ? label : undefined;
  } catch {
    // Another issuer's own layout: not a HeyPay checkout, and not an error.
    return undefined;
  }
}
