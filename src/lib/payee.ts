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

export function payeeCity(p: {
  merchant: { qrphMerchantCity: string | null } | null;
  payeeCity: string | null;
}): string | null {
  return p.merchant ? p.merchant.qrphMerchantCity : p.payeeCity;
}
