import { afterEach, describe, expect, it, vi } from "vitest";
import { railPayload } from "@/server/observability/payment-trail";
import { xenditChannelFor } from "@/server/rails/xendit-channels";
import { __resetHorizonForTests, getHorizon, getNetworkPassphrase } from "@/server/stellar/horizon";
import { assetIssuer } from "@/server/stellar/assets";
import { qrRail } from "@/server/rails/qr";

const MAINNET_PASSPHRASE = "Public Global Stellar Network ; September 2015";
const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
// Built at runtime so secret scanners do not read the fake key as a real one.
const FAKE_LIVE_KEY = ["sk", "live", "SuperSecretKey1234567890"].join("_");

const ENV_KEYS = [
  "STELLAR_NETWORK",
  "STELLAR_NETWORK_PASSPHRASE",
  "STELLAR_HORIZON_URL",
  "SOROBAN_RPC_URL",
  "USDC_ASSET_ISSUER",
  "QR_PAYOUT_RAIL",
  "PAYMONGO_SECRET_KEY",
  "PAYMONGO_ALLOW_LIVE_ON_TESTNET",
] as const;

const savedEnv: Record<string, string | undefined> = {};
for (const k of ENV_KEYS) savedEnv[k] = process.env[k];

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  __resetHorizonForTests();
  vi.restoreAllMocks();
});

describe("mainnet isolation & security guards (#274 / #276)", () => {
  it("throws when STELLAR_NETWORK conflicts with STELLAR_NETWORK_PASSPHRASE", () => {
    process.env.STELLAR_NETWORK = "mainnet";
    process.env.STELLAR_NETWORK_PASSPHRASE = TESTNET_PASSPHRASE;
    expect(() => getNetworkPassphrase()).toThrow(/conflicts/i);

    process.env.STELLAR_NETWORK = "testnet";
    process.env.STELLAR_NETWORK_PASSPHRASE = MAINNET_PASSPHRASE;
    expect(() => getNetworkPassphrase()).toThrow(/conflicts/i);
  });

  it("refuses HTTP and testnet STELLAR_HORIZON_URL on mainnet", () => {
    process.env.STELLAR_NETWORK = "mainnet";
    process.env.STELLAR_NETWORK_PASSPHRASE = MAINNET_PASSPHRASE;
    process.env.STELLAR_HORIZON_URL = "http://horizon.stellar.org";
    expect(() => getHorizon()).toThrow(/https:\/\//i);

    __resetHorizonForTests();
    process.env.STELLAR_HORIZON_URL = "https://horizon-testnet.stellar.org";
    expect(() => getHorizon()).toThrow(/test network/i);
  });

  it("refuses testnet USDC issuer fallback when mainnet is active", () => {
    process.env.STELLAR_NETWORK = "mainnet";
    process.env.STELLAR_NETWORK_PASSPHRASE = MAINNET_PASSPHRASE;
    delete process.env.USDC_ASSET_ISSUER;
    expect(assetIssuer("USDC")).toBeNull();
  });

  it("refuses QR_PAYOUT_RAIL=mock on mainnet", () => {
    process.env.STELLAR_NETWORK = "mainnet";
    process.env.STELLAR_NETWORK_PASSPHRASE = MAINNET_PASSPHRASE;
    process.env.QR_PAYOUT_RAIL = "mock";
    expect(() => qrRail()).toThrow(/not permitted on Stellar mainnet/i);
  });

  it("validates PayMongo key when QR_PAYOUT_RAIL=paymongo", () => {
    process.env.STELLAR_NETWORK = "testnet";
    process.env.STELLAR_NETWORK_PASSPHRASE = TESTNET_PASSPHRASE;
    process.env.QR_PAYOUT_RAIL = "paymongo";
    process.env.PAYMONGO_SECRET_KEY = "sk_live_not_allowed_on_testnet";
    delete process.env.PAYMONGO_ALLOW_LIVE_ON_TESTNET;
    expect(() => qrRail()).toThrow(/live key off Stellar mainnet/i);
  });

  it("does not resolve prototype keys in xenditChannelFor", () => {
    expect(xenditChannelFor("toString")).toBeNull();
    expect(xenditChannelFor("__proto__")).toBeNull();
    expect(xenditChannelFor("constructor")).toBeNull();
    expect(xenditChannelFor("GCASH")).toBe("PH_GCASH");
  });

  it("allowlists railPayload and strips holder names, free-form provider_error, Basic auth, emails, and API keys", () => {
    const out = railPayload({
      id: "tr_abc123",
      status: "failed",
      provider_error: "Rejected for Maria Santos with Basic c2tfbGl2ZV9zZWNyZXQ6",
      provider_error_code: "ACCOUNT_CLOSED",
      source_account: {
        number: "422123205223",
        name: "Ronald Secret Holder",
        bic: "PAEYPHM2XXX",
      },
      destination_account: {
        number: "09171234567",
        name: "Juan Dela Cruz",
        account_holder_name: "Maria Santos",
        bic: "GXCHPHM2XXX",
      },
      email_to: ["merchant@example.com"],
      note: `key ${FAKE_LIVE_KEY} and xnd_production_SecretToken999`,
    });
    expect(out).toBeDefined();
    expect(out).not.toContain("422123205223");
    expect(out).not.toContain("09171234567");
    expect(out).not.toContain("Ronald Secret Holder");
    expect(out).not.toContain("Juan Dela Cruz");
    expect(out).not.toContain("Maria Santos");
    expect(out).not.toContain("c2tfbGl2ZV9zZWNyZXQ6");
    expect(out).not.toContain("merchant@example.com");
    expect(out).not.toContain(FAKE_LIVE_KEY);
    expect(out).not.toContain("xnd_production_SecretToken999");
    expect(out).toContain("****5223");
    expect(out).toContain("****4567");
    expect(out).toContain("tr_abc123");
    expect(out).toContain("ACCOUNT_CLOSED");
  });
});
