// src/lib/payee.ts
//
// Who a payment pays, for display: the merchant, or the name read from a QR Ph
// code no merchant owns.

const UNNAMED_PAYEE = "QR Ph recipient";

export function payeeName(p: {
  merchant: { businessName: string } | null;
  payeeName: string | null;
}): string {
  return p.merchant?.businessName ?? p.payeeName ?? UNNAMED_PAYEE;
}

type ShopPlace = { location: string | null; qrphMerchantCity: string | null };

/**
 * Where a shop is: as its owner typed it, or as its QR Ph code says. A code has room
 * for 15 characters and GCash stops at 14, so "Barangay San Isidro" is cut in there.
 */
export function shopPlace(m: ShopPlace): string | null {
  return m.location ?? m.qrphMerchantCity;
}

export function payeeCity(p: {
  merchant: ShopPlace | null;
  payeeCity: string | null;
}): string | null {
  return p.merchant ? shopPlace(p.merchant) : p.payeeCity;
}
