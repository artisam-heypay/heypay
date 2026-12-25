import { describe, it, expect, afterEach } from "vitest";
import { Asset, Networks } from "@stellar/stellar-sdk";
import { assetContract, railPayload } from "@/server/observability/payment-trail";

afterEach(() => {
  delete process.env.STELLAR_NETWORK;
  delete process.env.USDC_ASSET_ISSUER;
});

describe("payment trail", () => {
  it("names the native asset's contract, with no issuer", () => {
    expect(assetContract("XLM")).toEqual({
      asset_issuer: null,
      asset_contract_id: Asset.native().contractId(Networks.TESTNET),
    });
  });

  it("names an issued asset's issuer and contract", () => {
    const issuer = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
    const trail = assetContract("USDC");
    expect(trail.asset_issuer).toBe(issuer);
    expect(trail.asset_contract_id).toBe(new Asset("USDC", issuer).contractId(Networks.TESTNET));
    expect(trail.asset_contract_id).toMatch(/^C[A-Z2-7]{55}$/);
  });

  it("reports nothing rather than throwing when the asset is not configured", () => {
    process.env.STELLAR_NETWORK = "mainnet";
    expect(assetContract("USDC")).toEqual({ asset_issuer: null, asset_contract_id: null });
  });

  it("allowlists safe rail payload fields, drops free-form/PII values, and caps JSON length", () => {
    expect(railPayload(undefined)).toBeUndefined();
    expect(railPayload({ id: "disb-1" })).toBe('{"id":"disb-1"}');
    // Disallowed fields, non-code error strings (like emails), and non-string
    // primitives in code-only fields (e.g. boolean/null) are dropped.
    expect(
      railPayload({
        id: "tr_1",
        blob: "disallowed",
        provider_error: "Juan Dela Cruz Basic c2tfbGl2ZTpx",
        failure_code: "failed for merchant@example.com",
        provider_error_code: "ACCOUNT_CLOSED",
      }),
    ).toBe('{"id":"tr_1","provider_error_code":"ACCOUNT_CLOSED"}');
    expect(
      railPayload({
        id: "tr_2",
        provider_error_code: true,
        failure_code: null,
      }),
    ).toBe('{"id":"tr_2"}');
    // Oversized allowlisted payload is capped to MAX_PAYLOAD_CHARS + ellipsis.
    expect(railPayload({ reference_number: "x".repeat(20_000) })!.length).toBe(8_001);
  });
});
