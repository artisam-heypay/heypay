import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
import { CheckoutPay } from "./CheckoutPay";

const reply = (body: unknown, ok = true) => ({ ok, json: async () => body });
const fetchMock = vi.fn();
const sent = (n: number) => JSON.parse(fetchMock.mock.calls[n]![1].body);

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  render(<CheckoutPay checkoutId="chk_1" merchantName="Cafe" amountPhp="120.00" />);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("CheckoutPay", () => {
  it("quotes the checkout and goes on to confirm it", async () => {
    fetchMock.mockResolvedValue(reply({ paymentId: "p1" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue to pay" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/payer/pay/p1/confirm"));
    expect(sent(0)).toEqual({ checkoutId: "chk_1", chooseAsset: true });
  });

  it("asks for the coin when either can pay, and quotes the one picked", async () => {
    const choose = ["XLM", "USDC"].map((asset) => ({ asset, amountAsset: "5", available: "9" }));
    fetchMock
      .mockResolvedValueOnce(reply({ choose }))
      .mockResolvedValue(reply({ paymentId: "p2" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue to pay" }));
    fireEvent.click(await screen.findByRole("button", { name: /^USDC/ }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/payer/pay/p2/confirm"));
    expect(sent(1)).toEqual({ checkoutId: "chk_1", asset: "USDC" });
  });

  it("says why a payment was refused and lets the payer try again", async () => {
    fetchMock.mockResolvedValue(
      reply({ error: { message: "This order is already paid." } }, false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Continue to pay" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This order is already paid.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
  });

  it("switches a payer whose own wallet is short to the HeyPay wallet, then quotes again", async () => {
    fetchMock
      .mockResolvedValueOnce(
        reply(
          {
            error: {
              message: "Your wallet has 1.0000000 XLM to spend. This payment needs 10.0000000 XLM.",
              details: { reason: "own_wallet_short", asset: "XLM", heypayAsset: "XLM" },
            },
          },
          false,
        ),
      )
      .mockResolvedValueOnce(reply({ walletMode: "CUSTODIAL" }))
      .mockResolvedValue(reply({ paymentId: "p3" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue to pay" }));
    // The page's own button retries, so the notice adds no second one.
    expect(await screen.findAllByRole("button", { name: "Try again" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Use HeyPay wallet" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/payer/pay/p3/confirm"));
    expect(fetchMock.mock.calls[1]![0]).toBe("/api/wallet/external");
    expect(fetchMock.mock.calls[1]![1]).toMatchObject({ method: "PATCH" });
    expect(sent(1)).toEqual({ walletMode: "CUSTODIAL" });
    expect(sent(2)).toEqual({ checkoutId: "chk_1", chooseAsset: true });
  });
});
