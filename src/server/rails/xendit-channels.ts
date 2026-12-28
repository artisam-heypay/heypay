// src/server/rails/xendit-channels.ts
//
// HeyPay's settlement bank codes (src/server/merchant/banks.ts) → Xendit payout
// channel codes, from `GET /payouts_channels?currency=PHP`. For the
// e-wallets the account number is the registered mobile number.
import "server-only";

const CHANNELS: Readonly<Record<string, string>> = {
  BPI: "PH_BPI",
  BDO: "PH_BDO",
  UBP: "PH_UBP",
  METROBANK: "PH_MET",
  LANDBANK: "PH_LBP",
  PNB: "PH_PNB",
  SECURITYBANK: "PH_SEC",
  CTBC: "PH_CTBC",
  RCBC: "PH_RCBC",
  GCASH: "PH_GCASH",
  MAYA: "PH_PAYMAYA",
  SHOPEEPAY: "PH_SHOPEE",
  GRABPAY: "PH_GRABPAY",
  GOTYME: "PH_GOTYME",
  MARIBANK: "PH_SEA", // Seabank Philippines, MariBank's former name
  CHINABANK: "PH_CBC",
  EASTWEST: "PH_EWB",
  PSBANK: "PH_PSB",
  DBP: "PH_DBP",
  CIMB: "PH_CIMB",
  BANKO: "PH_BPIDB",
  BDONETWORK: "PH_ONB",
};

/** The Xendit channel for a HeyPay bank code, or null when Xendit cannot pay it. */
export function xenditChannelFor(bankCode: string): string | null {
  return Object.hasOwn(CHANNELS, bankCode) ? CHANNELS[bankCode]! : null;
}
