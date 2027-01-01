import { describe, it, expect, vi, beforeEach } from "vitest";

const findUnique = vi.hoisted(() => vi.fn());
const captureRawEvent = vi.hoisted(() => vi.fn());
const enabled = vi.hoisted(() => ({ value: true }));

vi.mock("@/server/db", () => ({ db: { user: { findUnique } } }));
vi.mock("@/server/observability/analytics", () => ({
  analyticsEnabled: () => enabled.value,
  captureRawEvent,
}));

import { analyticsPerson, syncAnalyticsPerson } from "@/server/observability/analytics-person";

beforeEach(() => {
  vi.clearAllMocks();
  enabled.value = true;
});

describe("syncAnalyticsPerson", () => {
  it("sets the payer's email, wallet address and sign-up time on their PostHog person", async () => {
    findUnique.mockResolvedValue({
      email: "juan@example.com",
      walletMode: "CUSTODIAL",
      externalPublicKey: null,
      createdAt: new Date("2026-10-14T04:12:38.991Z"),
      wallet: { stellarPublicKey: "GCUSTODIAL" },
    });

    syncAnalyticsPerson({ id: "u1", role: "PAYER", username: "juan" });

    await vi.waitFor(() => expect(captureRawEvent).toHaveBeenCalled());
    expect(captureRawEvent).toHaveBeenCalledWith("$set", "u1", {
      $set: {
        role: "PAYER",
        username: "juan",
        email: "juan@example.com",
        wallet_address: "GCUSTODIAL",
        wallet_mode: "CUSTODIAL",
      },
      $set_once: { signed_up_at: "2026-10-14T04:12:38.991Z" },
    });
  });

  it("sends only the email for a merchant, who has no wallet", async () => {
    findUnique.mockResolvedValue({
      email: "shop@example.com",
      walletMode: "CUSTODIAL",
      externalPublicKey: null,
      createdAt: new Date("2026-10-14T04:32:32.491Z"),
      wallet: null,
    });

    syncAnalyticsPerson({ id: "m1", role: "MERCHANT", username: "shop" });

    await vi.waitFor(() => expect(captureRawEvent).toHaveBeenCalled());
    expect(captureRawEvent.mock.calls[0]![2].$set).toEqual({
      role: "MERCHANT",
      username: "shop",
      email: "shop@example.com",
    });
  });

  it("does not touch the database when analytics is off", async () => {
    enabled.value = false;
    syncAnalyticsPerson({ id: "u1", role: "PAYER", username: "juan" });
    await new Promise((r) => setTimeout(r, 0));
    expect(findUnique).not.toHaveBeenCalled();
    expect(captureRawEvent).not.toHaveBeenCalled();
  });
});

describe("analyticsPerson", () => {
  it("leaves the details out instead of breaking the page when the lookup fails", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    findUnique.mockRejectedValue(new Error("database is away"));
    await expect(analyticsPerson("u1")).resolves.toEqual({});
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });
});
