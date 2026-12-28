import { describe, expect, it } from "vitest";
import { SUPPORTED_BANKS } from "@/server/merchant/banks";
import { paymongoBicFor } from "@/server/rails/paymongo-channels";

describe("paymongoBicFor", () => {
  it("maps every HeyPay bank code to its live InstaPay BIC", () => {
    expect(
      Object.fromEntries(SUPPORTED_BANKS.map((b) => [b.code, paymongoBicFor(b.code)])),
    ).toEqual({
      GCASH: "GXCHPHM2XXX",
      MAYA: "PAPHPHM1XXX",
      BPI: "BOPIPHMMXXX",
      BDO: "BNORPHMMXXX",
      UBP: "UBPHPHMMXXX",
      METROBANK: "MBTCPHMMXXX",
      LANDBANK: "TLBPPHMMXXX",
      PNB: "PNBMPHMMTOD",
      SECURITYBANK: "SETCPHMMXXX",
      CTBC: "CTCBPHMMXXX",
      RCBC: "RCBCPHMMXXX",
      SHOPEEPAY: "SHPHPHM2XXX",
      GRABPAY: "GPNEPHM2XXX",
      GOTYME: "GOTYPHM2XXX",
      MARIBANK: "LAUIPHM2XXX",
      CHINABANK: "CHBKPHMMXXX",
      EASTWEST: "EWBCPHMMXXX",
      PSBANK: "PHSBPHMMXXX",
      DBP: "DBPHPHMMXXX",
      CIMB: "CIPHPHMMXXX",
      BANKO: "BPDIPHM1XXX",
      BDONETWORK: "ONNRPHM1XXX",
    });
  });

  it("returns null for a code PayMongo cannot pay, including object built-ins", () => {
    expect(paymongoBicFor("NOT_A_BANK")).toBeNull();
    expect(paymongoBicFor("")).toBeNull();
    expect(paymongoBicFor("bpi")).toBeNull();
    expect(paymongoBicFor("toString")).toBeNull();
    expect(paymongoBicFor("__proto__")).toBeNull();
  });

  // A merchant can only pick a bank from SUPPORTED_BANKS. One with no BIC
  // would onboard fine and then fail every payout.
  it("has an 11-character BIC for every bank a merchant can choose", () => {
    for (const bank of SUPPORTED_BANKS) {
      expect(paymongoBicFor(bank.code), bank.code).toMatch(/^[A-Z0-9]{11}$/);
    }
  });
});
