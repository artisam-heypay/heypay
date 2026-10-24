import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";

const posthog = vi.hoisted(() => ({
  __loaded: true,
  init: vi.fn(),
  register: vi.fn(),
  identify: vi.fn(),
  setPersonProperties: vi.fn(),
  reset: vi.fn(),
  get_property: vi.fn(),
  get_distinct_id: vi.fn(),
}));
vi.mock("posthog-js", () => ({ default: posthog }));
vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

// The key is read when the module loads, so it is set before the import.
async function loadIdentify() {
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test");
  vi.resetModules();
  return (await import("./PostHogProvider")).AnalyticsIdentify;
}

describe("AnalyticsIdentify", () => {
  beforeEach(() => vi.clearAllMocks());

  it("identifies a payer with their email and wallet addresses", async () => {
    const AnalyticsIdentify = await loadIdentify();
    posthog.get_distinct_id.mockReturnValue("anon-id");
    render(
      <AnalyticsIdentify
        userId="u1"
        role="PAYER"
        username="juan"
        email="juan@example.com"
        walletAddress="GCUSTODIAL"
        walletMode="EXTERNAL"
        externalWalletAddress="GFREIGHTER"
        signedUpAt="2026-10-14T04:12:38.991Z"
      />,
    );
    expect(posthog.identify).toHaveBeenCalledWith(
      "u1",
      {
        role: "PAYER",
        username: "juan",
        email: "juan@example.com",
        wallet_address: "GCUSTODIAL",
        wallet_mode: "EXTERNAL",
        external_wallet_address: "GFREIGHTER",
      },
      { signed_up_at: "2026-10-14T04:12:38.991Z" },
    );
  });

  it("adds the details to a user identified before they were sent, leaving out absent ones", async () => {
    const AnalyticsIdentify = await loadIdentify();
    posthog.get_distinct_id.mockReturnValue("u2");
    render(<AnalyticsIdentify userId="u2" role="PAYER" username="maria" walletAddress="GWALLET" />);
    expect(posthog.identify).not.toHaveBeenCalled();
    expect(posthog.setPersonProperties).toHaveBeenCalledWith(
      { role: "PAYER", username: "maria", wallet_address: "GWALLET" },
      {},
    );
  });
});
