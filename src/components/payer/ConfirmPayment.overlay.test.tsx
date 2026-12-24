import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { push, replace, refresh } = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace, refresh }),
  usePathname: () => "/payer/pay/p1/confirm",
}));

import { ConfirmPayment } from "@/components/payer/ConfirmPayment";
import { PaymentTrackerProvider } from "@/components/payer/PaymentTracker";

const OPTIONS = [
  { asset: "XLM", available: "100.0000000", canReceive: true },
  { asset: "USDC", available: "50.0000000", canReceive: true },
];

describe("ConfirmPayment under the real payment tracker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("leaves nothing over the way out of a refusal", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: "CONFLICT",
            message: "Not enough USDC — add more or pay with XLM.",
            details: { reason: "insufficient_balance", asset: "USDC", payWith: "XLM" },
          },
        }),
        { status: 409 },
      ),
    );

    render(
      <PaymentTrackerProvider userId="u1">
        <ConfirmPayment
          paymentId="p1"
          merchantId="m1"
          asset="USDC"
          assetOptions={OPTIONS}
          amountPhp="100.00"
          quotedRate="60.00000000"
          amountAsset="1.6666667"
          networkFeeXlm="0.0000100"
          quoteExpiresAt={new Date(Date.now() + 60_000).toISOString()}
          merchantName="Sari Store"
          walletPublicKey="GPAYER"
          availableAsset="50.0000000"
          approxPhp="3000.00"
        />
      </PaymentTrackerProvider>,
    );

    await user.click(screen.getByRole("button", { name: /^Pay / }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Pay with XLM" })).toBeInTheDocument(),
    );

    // The full-screen "Payment didn't go through" must not stay over
    // "Add USDC" and "Pay with XLM".
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
