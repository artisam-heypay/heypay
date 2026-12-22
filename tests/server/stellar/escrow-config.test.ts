import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { captureException } = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock("@/server/observability/error-tracking", () => ({ captureException }));

import {
  escrowAppliesTo,
  escrowContractId,
  escrowTimeoutLedgers,
} from "@/server/stellar/escrow-config";

describe("escrowAppliesTo", () => {
  afterEach(() => {
    delete process.env.ESCROW_ENABLED;
    vi.unstubAllEnvs();
  });

  it("cannot be turned off on mainnet", () => {
    vi.stubEnv("STELLAR_NETWORK", "mainnet");
    vi.stubEnv("STELLAR_NETWORK_PASSPHRASE", undefined);
    process.env.ESCROW_ENABLED = "false";
    expect(escrowAppliesTo("XLM")).toBe(true);
    expect(escrowAppliesTo("USDC")).toBe(true);
    expect(escrowAppliesTo("USDT")).toBe(false);
  });

  it("is off for every asset unless ESCROW_ENABLED is true", () => {
    expect(escrowAppliesTo("XLM")).toBe(false);
    process.env.ESCROW_ENABLED = "false";
    expect(escrowAppliesTo("USDC")).toBe(false);
  });

  it("covers the assets that have an escrow instance: XLM and USDC, not USDT", () => {
    process.env.ESCROW_ENABLED = "true";
    expect(escrowAppliesTo("XLM")).toBe(true);
    expect(escrowAppliesTo("USDC")).toBe(true);
    expect(escrowAppliesTo("USDT")).toBe(false);
  });
});

describe("escrowTimeoutLedgers", () => {
  beforeEach(() => {
    captureException.mockClear();
  });
  afterEach(() => {
    delete process.env.ESCROW_TIMEOUT_LEDGERS;
  });

  it("is null when unset or empty, so the contract's own window stays", () => {
    expect(escrowTimeoutLedgers()).toBeNull();
    process.env.ESCROW_TIMEOUT_LEDGERS = "  ";
    expect(escrowTimeoutLedgers()).toBeNull();
    expect(captureException).not.toHaveBeenCalled();
  });

  it("reads a positive ledger count", () => {
    process.env.ESCROW_TIMEOUT_LEDGERS = " 12 ";
    expect(escrowTimeoutLedgers()).toBe(12);
    process.env.ESCROW_TIMEOUT_LEDGERS = "17280";
    expect(escrowTimeoutLedgers()).toBe(17_280);
  });

  it.each(["0", "-5", "1.5", "12s", "4294967296"])("ignores %s and reports it once", (value) => {
    process.env.ESCROW_TIMEOUT_LEDGERS = value;
    expect(escrowTimeoutLedgers()).toBeNull();
    expect(escrowTimeoutLedgers()).toBeNull();
    expect(captureException).toHaveBeenCalledTimes(1);
  });
});

describe("escrowContractId", () => {
  afterEach(() => {
    delete process.env.ESCROW_CONTRACT_ID;
    delete process.env.ESCROW_CONTRACT_ID_USDC;
  });

  it("reads each asset's own escrow instance", () => {
    process.env.ESCROW_CONTRACT_ID = "CXLM";
    process.env.ESCROW_CONTRACT_ID_USDC = " CUSDC ";
    expect(escrowContractId("XLM")).toBe("CXLM");
    expect(escrowContractId("USDC")).toBe("CUSDC");
  });

  it("is null for an asset with no instance configured, and for one that has no escrow", () => {
    process.env.ESCROW_CONTRACT_ID = "CXLM";
    expect(escrowContractId("USDC")).toBeNull();
    process.env.ESCROW_CONTRACT_ID_USDC = "  ";
    expect(escrowContractId("USDC")).toBeNull();
    expect(escrowContractId("USDT")).toBeNull();
  });
});
