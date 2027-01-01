import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { dec } from "@/lib/money";
import { resetDb } from "../helpers/db";

const user = { id: "", username: "ana", role: "PAYER" as const, isActive: true };
vi.mock("@/server/auth/sessions", () => ({ requireRole: async () => user }));
const { findStrictSendPaths, getAssetRate } = vi.hoisted(() => ({
  findStrictSendPaths: vi.fn(),
  getAssetRate: vi.fn(),
}));
vi.mock("@/server/stellar/paths", () => ({ findStrictSendPaths, findConversionRoute: vi.fn() }));
vi.mock("@/server/payments/rate", () => ({ getAssetRate }));

import { GET } from "@/app/api/wallet/swap/quote/route";

const quote = (query: string) =>
  GET(new NextRequest(`http://localhost:3000/api/wallet/swap/quote?${query}`), {
    params: Promise.resolve({}),
  });

beforeEach(async () => {
  await resetDb();
  user.id = randomUUID();
  process.env.PAYMENT_ASSETS = "XLM,USDC";
  findStrictSendPaths.mockReset().mockResolvedValue([{ destAmount: dec("2"), path: [] }]);
  getAssetRate
    .mockReset()
    .mockImplementation(async (asset: string) => dec(asset === "XLM" ? "12.5" : "58"));
});
afterEach(() => {
  delete process.env.PAYMENT_ASSETS;
});

describe("GET /api/wallet/swap/quote", () => {
  it("prices an amount of the coin, and says what one of each coin is worth in pesos", async () => {
    const res = await quote("from=XLM&amount=10");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      from: "XLM",
      to: "USDC",
      mode: "strict_send",
      php: null,
      amount: "10.0000000",
      estimated: "2.0000000",
      minReceived: "1.9800000",
      rates: { XLM: "12.50000000", USDC: "58.00000000" },
    });
  });

  it("prices an amount in pesos as the coins it is worth, in both directions", async () => {
    expect(await (await quote("from=XLM&php=100")).json()).toMatchObject({
      php: "100",
      amount: "8.0000000",
    });
    expect(findStrictSendPaths).toHaveBeenLastCalledWith("XLM", "USDC", dec("8"));
    expect(await (await quote("from=USDC&php=100")).json()).toMatchObject({
      mode: "strict_receive",
      php: "100",
      amount: "1.7241379", // 100 / 58 = 1.72413793..., rounded down
    });
  });

  it("still prices the coin when there is no peso price, and refuses pesos", async () => {
    getAssetRate.mockResolvedValue(null);
    expect(await (await quote("from=XLM&amount=10")).json()).toMatchObject({
      amount: "10.0000000",
      rates: { XLM: null, USDC: null },
    });
    const refused = await quote("from=XLM&php=100");
    expect(refused.status).toBe(409);
    expect((await refused.json()).error.message).toBe(
      "There is no peso price for XLM right now. Type it in XLM.",
    );
  });

  it.each([
    ["both a coin amount and pesos", "from=XLM&amount=10&php=100"],
    ["neither", "from=XLM"],
    ["a fraction of a centavo", "from=XLM&php=1.234"],
    ["zero pesos", "from=XLM&php=0"],
  ])("refuses %s", async (_, query) => {
    expect((await quote(query)).status).toBe(400);
    expect(findStrictSendPaths).not.toHaveBeenCalled();
  });
});
