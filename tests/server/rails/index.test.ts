import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Decimal } from "@/lib/money";
import { fastSettleEnabled, selectRail } from "@/server/rails/index";
import { mockProvider } from "@/server/rails/mock";
import { paymongoProvider } from "@/server/rails/paymongo";
import { xenditProvider } from "@/server/rails/xendit";

const KEYS = [
  "PAYMENT_RAIL",
  "XENDIT_SECRET_KEY",
  "PAYMONGO_SECRET_KEY",
  "PAYOUT_FAST_SETTLE",
  "STELLAR_NETWORK",
  "STELLAR_NETWORK_PASSPHRASE",
  "PAYMONGO_SOURCE_ACCOUNT_NUMBER",
  "PAYMONGO_SOURCE_ACCOUNT_NAME",
  "PAYMONGO_ALLOW_LIVE_ON_TESTNET",
  "NEXT_PHASE",
] as const;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  process.env.STELLAR_NETWORK = "testnet";
  delete process.env.STELLAR_NETWORK_PASSPHRASE;
  delete process.env.NEXT_PHASE;
  delete process.env.PAYMONGO_ALLOW_LIVE_ON_TESTNET;
  process.env.PAYMONGO_SOURCE_ACCOUNT_NUMBER = "0000000001";
  process.env.PAYMONGO_SOURCE_ACCOUNT_NAME = "HeyPay Inc.";
});

const onMainnet = () => {
  process.env.STELLAR_NETWORK = "mainnet";
  delete process.env.STELLAR_NETWORK_PASSPHRASE;
};
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("selectRail", () => {
  it("returns the Xendit provider for PAYMENT_RAIL=xendit", () => {
    expect(selectRail("xendit")).toBe(xenditProvider);
    expect(selectRail(' "Xendit" ')).toBe(xenditProvider);
  });
  it("returns the PayMongo provider for PAYMENT_RAIL=paymongo", () => {
    process.env.PAYMONGO_SECRET_KEY = "sk_test_abc";
    expect(selectRail("paymongo")).toBe(paymongoProvider);
    expect(selectRail(" 'PayMongo' ")).toBe(paymongoProvider);
  });
  it("refuses PayMongo without its secret key instead of falling back", () => {
    delete process.env.PAYMONGO_SECRET_KEY;
    expect(() => selectRail("paymongo")).toThrow(
      "PAYMENT_RAIL=paymongo but PAYMONGO_SECRET_KEY is not set",
    );
    process.env.PAYMONGO_SECRET_KEY = "   ";
    expect(() => selectRail("paymongo")).toThrow(/PAYMONGO_SECRET_KEY is not set/);
  });
  it("needs no PayMongo key for the other rails", () => {
    delete process.env.PAYMONGO_SECRET_KEY;
    expect(selectRail("xendit")).toBe(xenditProvider);
    expect(selectRail("mock")).toBe(mockProvider);
  });
  it("returns the mock provider for PAYMENT_RAIL=mock", () => {
    expect(selectRail("mock")).toBe(mockProvider);
  });
  it("defaults to the mock provider when unset or unknown, including the retired pdax", () => {
    expect(selectRail(undefined)).toBe(mockProvider);
    expect(selectRail("nonsense")).toBe(mockProvider);
    expect(selectRail("pdax")).toBe(mockProvider);
  });

  it("refuses PayMongo without its source account", () => {
    process.env.PAYMONGO_SECRET_KEY = "sk_test_abc";
    delete process.env.PAYMONGO_SOURCE_ACCOUNT_NAME;
    expect(() => selectRail("paymongo")).toThrow(
      "PayMongo payouts need PAYMONGO_SOURCE_ACCOUNT_NAME set",
    );
    delete process.env.PAYMONGO_SOURCE_ACCOUNT_NUMBER;
    expect(() => selectRail("paymongo")).toThrow(
      "PayMongo payouts need PAYMONGO_SOURCE_ACCOUNT_NUMBER and PAYMONGO_SOURCE_ACCOUNT_NAME set",
    );
  });

  it("refuses a public PayMongo key", () => {
    process.env.PAYMONGO_SECRET_KEY = "pk_test_abc";
    expect(() => selectRail("paymongo")).toThrow(/not a secret key/);
  });

  it("refuses a live PayMongo key off mainnet unless explicitly allowed", () => {
    process.env.PAYMONGO_SECRET_KEY = "sk_live_abc";
    expect(() => selectRail("paymongo")).toThrow(/live key off Stellar mainnet/);
    process.env.PAYMONGO_ALLOW_LIVE_ON_TESTNET = "yes";
    expect(() => selectRail("paymongo")).toThrow(/live key off Stellar mainnet/);
    process.env.PAYMONGO_ALLOW_LIVE_ON_TESTNET = "true";
    expect(selectRail("paymongo")).toBe(paymongoProvider);
  });

  describe("on Stellar mainnet", () => {
    beforeEach(onMainnet);

    it.each([undefined, "", "  ", "mock", ' "MOCK" ', "nonsense", "pdax"])(
      "refuses PAYMENT_RAIL=%j instead of falling back to the mock",
      (name) => {
        expect(() => selectRail(name)).toThrow(/cannot settle payments on Stellar mainnet/);
      },
    );

    it("needs a live PayMongo key", () => {
      process.env.PAYMONGO_SECRET_KEY = "sk_test_abc";
      expect(() => selectRail("paymongo")).toThrow(/must be a live key \(sk_live_\.\.\.\)/);
      process.env.PAYMONGO_ALLOW_LIVE_ON_TESTNET = "true";
      expect(() => selectRail("paymongo")).toThrow(/must be a live key/);
      process.env.PAYMONGO_SECRET_KEY = "sk_live_abc";
      expect(selectRail("paymongo")).toBe(paymongoProvider);
    });

    it("needs the PayMongo source account", () => {
      process.env.PAYMONGO_SECRET_KEY = "sk_live_abc";
      delete process.env.PAYMONGO_SOURCE_ACCOUNT_NUMBER;
      expect(() => selectRail("paymongo")).toThrow(/PAYMONGO_SOURCE_ACCOUNT_NUMBER/);
    });

    it("refuses Xendit, even with a production key: PayMongo is the sole mainnet rail", () => {
      process.env.PAYMONGO_SECRET_KEY = "sk_live_abc";
      for (const key of ["xnd_development_abc", "xnd_production_abc"]) {
        process.env.XENDIT_SECRET_KEY = key;
        for (const name of ["xendit", ' "XENDIT" ']) {
          expect(() => selectRail(name)).toThrow(/only mainnet payout rail, so set it to paymongo/);
        }
      }
    });

    it("lets `next build` evaluate the module without secrets, refusing every use", async () => {
      process.env.NEXT_PHASE = "phase-production-build";
      delete process.env.PAYMONGO_SECRET_KEY;
      delete process.env.XENDIT_SECRET_KEY;
      expect(selectRail("paymongo")).toBe(paymongoProvider);
      for (const name of ["xendit", "mock", undefined]) {
        const refused = selectRail(name);
        expect(refused).not.toBe(xenditProvider);
        expect(refused).not.toBe(mockProvider);
        await expect(
          refused.createPayout({
            ref: "TXN-1",
            phpAmount: new Decimal("1"),
            bank: { bankCode: "BDO", accountName: "A", accountNumber: "1" },
            receiptEmail: null,
          }),
        ).rejects.toThrow(/cannot settle payments on Stellar mainnet/);
      }
      const stand = selectRail("mock");
      expect(stand.supportsAsset("XLM")).toBe(false);
      await expect(stand.getDepositAddress("XLM")).rejects.toThrow(
        /cannot settle payments on Stellar mainnet/,
      );
      await expect(stand.getPayoutStatus("tr_1")).rejects.toThrow(/cannot settle payments/);
    });
  });

  it("checks configuration again once the build phase is over", () => {
    process.env.NEXT_PHASE = "phase-production-server";
    delete process.env.PAYMONGO_SECRET_KEY;
    expect(() => selectRail("paymongo")).toThrow(/PAYMONGO_SECRET_KEY is not set/);
  });
});

describe("fastSettleEnabled", () => {
  beforeEach(() => {
    process.env.PAYMENT_RAIL = "xendit";
    process.env.XENDIT_SECRET_KEY = "xnd_development_abc";
    process.env.STELLAR_NETWORK = "testnet";
    delete process.env.PAYOUT_FAST_SETTLE;
    delete process.env.STELLAR_NETWORK_PASSPHRASE;
  });

  it("is on for a Xendit test key on testnet", () => {
    expect(fastSettleEnabled()).toBe(true);
  });
  it("is off for a production key", () => {
    process.env.XENDIT_SECRET_KEY = "xnd_production_abc";
    expect(fastSettleEnabled()).toBe(false);
  });
  it("is off when no key is set", () => {
    delete process.env.XENDIT_SECRET_KEY;
    expect(fastSettleEnabled()).toBe(false);
  });
  it("is off on mainnet, even with a test key", () => {
    process.env.STELLAR_NETWORK = "mainnet";
    expect(fastSettleEnabled()).toBe(false);
  });
  it("is off on mainnet even when PAYOUT_FAST_SETTLE asks for it", () => {
    process.env.STELLAR_NETWORK = "mainnet";
    process.env.PAYOUT_FAST_SETTLE = "true";
    expect(fastSettleEnabled()).toBe(false);
  });
  it("is off on the mock rail", () => {
    process.env.PAYMENT_RAIL = "mock";
    expect(fastSettleEnabled()).toBe(false);
  });
  it("is off on PayMongo, whatever keys are set", () => {
    process.env.PAYMENT_RAIL = "paymongo";
    process.env.PAYMONGO_SECRET_KEY = "sk_test_abc";
    expect(fastSettleEnabled()).toBe(false);
    process.env.PAYOUT_FAST_SETTLE = "true";
    expect(fastSettleEnabled()).toBe(false);
  });
  it("is off when PAYOUT_FAST_SETTLE=false", () => {
    process.env.PAYOUT_FAST_SETTLE = ' "False" ';
    expect(fastSettleEnabled()).toBe(false);
  });
});
