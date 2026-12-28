export type SupportedBank = {
  code: string;
  name: string;
  /** What a tile shows in large type; `name` goes under it when it says more. */
  short: string;
  kind: "wallet" | "bank";
};

// E-wallets first: most small shops are paid out to GCash or Maya.
export const SUPPORTED_BANKS: readonly SupportedBank[] = [
  { code: "GCASH", name: "GCash", short: "GCash", kind: "wallet" },
  { code: "MAYA", name: "Maya", short: "Maya", kind: "wallet" },
  { code: "SHOPEEPAY", name: "ShopeePay", short: "ShopeePay", kind: "wallet" },
  { code: "GRABPAY", name: "GrabPay", short: "GrabPay", kind: "wallet" },
  { code: "GOTYME", name: "GoTyme Bank", short: "GoTyme", kind: "bank" },
  { code: "MARIBANK", name: "MariBank, formerly SeaBank", short: "MariBank", kind: "bank" },
  { code: "BPI", name: "Bank of the Philippine Islands", short: "BPI", kind: "bank" },
  { code: "BDO", name: "BDO Unibank", short: "BDO", kind: "bank" },
  { code: "UBP", name: "UnionBank of the Philippines", short: "UnionBank", kind: "bank" },
  { code: "METROBANK", name: "Metrobank", short: "Metrobank", kind: "bank" },
  { code: "LANDBANK", name: "Land Bank of the Philippines", short: "Landbank", kind: "bank" },
  { code: "PNB", name: "Philippine National Bank", short: "PNB", kind: "bank" },
  { code: "SECURITYBANK", name: "Security Bank", short: "Security Bank", kind: "bank" },
  { code: "CTBC", name: "CTBC Bank Philippines", short: "CTBC", kind: "bank" },
  { code: "RCBC", name: "Rizal Commercial Banking Corp.", short: "RCBC", kind: "bank" },
  { code: "CHINABANK", name: "China Banking Corporation", short: "Chinabank", kind: "bank" },
  { code: "EASTWEST", name: "East West Banking Corporation", short: "EastWest", kind: "bank" },
  { code: "PSBANK", name: "Philippine Savings Bank", short: "PSBank", kind: "bank" },
  { code: "DBP", name: "Development Bank of the Philippines", short: "DBP", kind: "bank" },
  { code: "CIMB", name: "CIMB Bank Philippines", short: "CIMB", kind: "bank" },
  { code: "BANKO", name: "BPI Direct BanKo", short: "BanKo", kind: "bank" },
  { code: "BDONETWORK", name: "BDO Network Bank", short: "BDO Network Bank", kind: "bank" },
] as const;

const BY_CODE = new Map(SUPPORTED_BANKS.map((b) => [b.code, b.name]));

export function getBankName(code: string): string | null {
  return BY_CODE.get(code) ?? null;
}
