// src/server/rails/paymongo-channels.ts
//
// HeyPay's settlement bank codes (src/server/merchant/banks.ts) → the BIC
// PayMongo expects as `destination_account.bic` on an InstaPay transfer.
// Checked against `GET /v1/wallets/receiving_institutions?provider=instapay`
// on the live account (2026-12-28); the name after each code is PayMongo's.
// For the e-wallets the account number is the registered mobile number.
import "server-only";

const INSTAPAY_BICS: Readonly<Record<string, string>> = {
  GCASH: "GXCHPHM2XXX", // G-Xchange, Inc.
  MAYA: "PAPHPHM1XXX", // Maya Philippines, Inc.
  BPI: "BOPIPHMMXXX", // Bank of the Philippine Islands / BPI Family
  BDO: "BNORPHMMXXX", // BDO Unibank, Inc.
  UBP: "UBPHPHMMXXX", // Union Bank of the Philippines
  METROBANK: "MBTCPHMMXXX", // Metropolitan Bank and Trust Company
  LANDBANK: "TLBPPHMMXXX", // Land Bank of The Philippines
  PNB: "PNBMPHMMTOD", // Philippine National Bank
  SECURITYBANK: "SETCPHMMXXX", // Security Bank Corporation
  CTBC: "CTCBPHMMXXX", // CTBC Bank (Philippines) Corporation
  RCBC: "RCBCPHMMXXX", // Rizal Commercial Banking Corporation
  SHOPEEPAY: "SHPHPHM2XXX", // ShopeePay Philippines, Inc.
  GRABPAY: "GPNEPHM2XXX", // GrabPay
  GOTYME: "GOTYPHM2XXX", // GoTyme Bank Corporation
  MARIBANK: "LAUIPHM2XXX", // MariBank Philippines, Inc.
  CHINABANK: "CHBKPHMMXXX", // China Banking Corporation
  EASTWEST: "EWBCPHMMXXX", // East West Banking Corporation
  PSBANK: "PHSBPHMMXXX", // Philippine Savings Bank
  DBP: "DBPHPHMMXXX", // Development Bank of the Philippines
  CIMB: "CIPHPHMMXXX", // CIMB Philippines, Inc.
  BANKO: "BPDIPHM1XXX", // BPI Direct BanKo
  BDONETWORK: "ONNRPHM1XXX", // BDO Network Bank
};

/** The HeyPay bank code for a BIC, or null when HeyPay has no name for that bank. */
export function bankCodeForBic(bic: string): string | null {
  const full = bic.length === 8 ? `${bic}XXX` : bic;
  return Object.keys(INSTAPAY_BICS).find((code) => INSTAPAY_BICS[code] === full) ?? null;
}

/** The InstaPay BIC for a HeyPay bank code, or null when PayMongo cannot pay it. */
export function paymongoBicFor(bankCode: string): string | null {
  return Object.hasOwn(INSTAPAY_BICS, bankCode) ? INSTAPAY_BICS[bankCode]! : null;
}
