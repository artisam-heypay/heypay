import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { dec } from "@/lib/money";

const user = { id: randomUUID(), username: "ana", role: "PAYER" as const, isActive: true };
vi.mock("@/server/auth/sessions", () => ({ requireRole: async () => user }));
const { executeSwap } = vi.hoisted(() => ({ executeSwap: vi.fn() }));
vi.mock("@/server/payer/swap", () => ({ executeSwap }));

import { POST } from "@/app/api/wallet/swap/route";

const origin = new URL(process.env.APP_URL ?? "http://localhost:3000").origin;
const post = (body: object) =>
  POST(
    new NextRequest(`${origin}/api/wallet/swap`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({}) },
  );
const swap = { from: "XLM", amount: "10", minReceived: "1.98" };

beforeEach(() => {
  executeSwap.mockReset().mockResolvedValue({
    txHash: "abc",
    from: "XLM",
    to: "USDC",
    sent: dec("10"),
    received: dec("2"),
  });
});

describe("POST /api/wallet/swap", () => {
  it("swaps nothing for a request without an id, which could not be told from a repeat", async () => {
    for (const body of [swap, { ...swap, requestId: "1" }]) {
      expect((await post(body)).status).toBe(400);
    }
    expect(executeSwap).not.toHaveBeenCalled();
  });

  it("passes the id on with the swap", async () => {
    const requestId = randomUUID();
    expect((await post({ ...swap, requestId })).status).toBe(200);
    expect(executeSwap).toHaveBeenCalledWith(
      expect.objectContaining({ userId: user.id, requestId, from: "XLM" }),
    );
  });
});
