import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SwapPanel } from "./SwapPanel";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const BALANCES = { XLM: "100.0000000", USDC: "2.0000000" };
const RATES = { XLM: "12.50000000", USDC: "58.00000000" };
const TX_URL = "https://stellar.expert/explorer/testnet/tx/abc123";

const ok = (body: unknown) => ({ ok: true, json: async () => body }) as Response;
const refusedWith = (message: string, reason?: string, status = 409) =>
  ({
    ok: false,
    status,
    json: async () => ({ error: { message, details: { reason } } }),
  }) as Response;
const QUOTE = {
  from: "XLM",
  to: "USDC",
  mode: "strict_send",
  amount: "10.0000000",
  estimated: "9.4458598",
  minReceived: "9.3514012",
};
const SWAPPED = {
  txHash: "abc123",
  txUrl: TX_URL,
  from: "XLM",
  to: "USDC",
  sent: "10.0000000",
  received: "9.4458598",
};
const gateway = { ok: false, status: 502, json: async () => JSON.parse("<html>") } as Response;

/** Quotes every time, and answers each swap with the next of `answers`; returns what was asked. */
function mockSwaps(answers: (() => Response)[]) {
  const asked: Record<string, unknown>[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (String(url).startsWith("/api/wallet/swap/quote")) return ok(QUOTE);
    asked.push(JSON.parse(String(init?.body)));
    return answers.shift()!();
  });
  return asked;
}

async function swapTenXlm() {
  render(<SwapPanel balances={BALANCES} rates={RATES} usdcOn />);
  await userEvent.type(screen.getByLabelText("Amount in XLM"), "10");
  await screen.findByText("9.3514012 USDC");
  await userEvent.click(screen.getByRole("button", { name: "Swap to USDC" }));
}

afterEach(() => {
  vi.restoreAllMocks();
  refresh.mockClear();
});

describe("SwapPanel", () => {
  it("asks the payer to turn on USDC before showing the form", () => {
    render(<SwapPanel balances={BALANCES} rates={RATES} usdcOn={false} />);
    expect(screen.getByRole("button", { name: /Turn on USDC/ })).toBeInTheDocument();
    expect(screen.queryByLabelText(/Amount in/)).not.toBeInTheDocument();
  });

  it("says on Testnet that the prices are not market prices, and nowhere else", () => {
    const { unmount } = render(<SwapPanel balances={BALANCES} rates={RATES} usdcOn testnet />);
    expect(screen.getByText(/Testnet prices do not reflect market prices/)).toBeInTheDocument();
    unmount();

    render(<SwapPanel balances={BALANCES} rates={RATES} usdcOn />);
    expect(
      screen.queryByText(/Testnet prices do not reflect market prices/),
    ).not.toBeInTheDocument();
  });

  it("quotes XLM to USDC as the payer types, then swaps and links to the transaction", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (String(url).startsWith("/api/wallet/swap/quote")) {
        return ok({
          from: "XLM",
          to: "USDC",
          mode: "strict_send",
          amount: "10.0000000",
          estimated: "9.4458598",
          minReceived: "9.3514012",
        });
      }
      expect(JSON.parse(String(init?.body))).toEqual({
        requestId: expect.any(String),
        from: "XLM",
        amount: "10.0000000",
        minReceived: "9.3514012",
      });
      return ok({
        txHash: "abc123",
        txUrl: TX_URL,
        from: "XLM",
        to: "USDC",
        sent: "10.0000000",
        received: "9.4458598",
      });
    });

    render(<SwapPanel balances={BALANCES} rates={RATES} usdcOn />);
    const swap = screen.getByRole("button", { name: "Swap to USDC" });
    expect(swap).toBeDisabled();

    await userEvent.type(screen.getByLabelText("Amount in XLM"), "10");
    expect(await screen.findByText("9.3514012 USDC")).toBeInTheDocument();
    expect(screen.getByText("You get at least")).toBeInTheDocument();
    expect(screen.getByText("9.4458598 USDC")).toBeInTheDocument();
    expect(String(fetchMock.mock.calls[0]![0])).toBe("/api/wallet/swap/quote?from=XLM&amount=10");

    await userEvent.click(swap);
    expect(
      await screen.findByText(/Swapped 10.0000000 XLM for 9.4458598 USDC/),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View transaction" })).toHaveAttribute("href", TX_URL);
    expect(refresh).toHaveBeenCalled();
  });

  it("quotes USDC to XLM as the most paid and the exact amount received", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      ok({
        from: "USDC",
        to: "XLM",
        mode: "strict_receive",
        amount: "1.0000000",
        estimated: "6.9753911",
        minReceived: "6.9056371",
      }),
    );
    render(<SwapPanel balances={BALANCES} rates={RATES} usdcOn />);
    await userEvent.click(screen.getByRole("radio", { name: /USDC/ }));
    await userEvent.type(screen.getByLabelText("Amount in USDC"), "1");

    expect(await screen.findByText("6.9056371 XLM")).toBeInTheDocument();
    expect(screen.getByText("You pay at most")).toBeInTheDocument();
    expect(screen.getByText("1.0000000 USDC")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Swap to XLM" })).toBeEnabled();
  });

  it("shows what the balances and the quote are worth in pesos, at the quote's own prices", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      ok({
        from: "XLM",
        to: "USDC",
        mode: "strict_send",
        php: null,
        amount: "10.0000000",
        estimated: "2.1000000",
        minReceived: "2.0790000",
        rates: { XLM: "13.00000000", USDC: "60.00000000" },
      }),
    );
    render(<SwapPanel balances={BALANCES} rates={RATES} usdcOn />);
    expect(
      screen.getByRole("radio", { name: /100\.0000000 XLM.*≈ ₱1,250\.00/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /2\.0000000 USDC.*≈ ₱116\.00/ })).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("Amount in XLM"), "10");
    const row = async (label: string) => (await screen.findByText(label)).parentElement;
    expect(await row("You pay")).toHaveTextContent("10.0000000 XLM≈ ₱130.00");
    expect(await row("You get about")).toHaveTextContent("2.1000000 USDC≈ ₱126.00");
    expect(await row("You get at least")).toHaveTextContent("2.0790000 USDC≈ ₱124.74");
  });

  it("takes the amount in pesos and swaps the coins they are worth, never that many coins", async () => {
    const asked: string[] = [];
    const sent: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (String(url).startsWith("/api/wallet/swap/quote")) {
        asked.push(String(url));
        return ok({
          from: "XLM",
          to: "USDC",
          mode: "strict_send",
          php: "100",
          amount: "8.0000000",
          estimated: "1.7000000",
          minReceived: "1.6830000",
          rates: RATES,
        });
      }
      sent.push(JSON.parse(String(init?.body)));
      return refusedWith("The price changed. Check the new amount and swap again.");
    });

    render(<SwapPanel balances={BALANCES} rates={RATES} usdcOn />);
    await userEvent.click(screen.getByRole("radio", { name: "PHP" }));
    await userEvent.type(screen.getByLabelText("Amount in PHP"), "100");

    const pays = (await screen.findByText("You pay")).parentElement;
    expect(pays).toHaveTextContent("8.0000000 XLM≈ ₱100.00");
    expect(asked.at(-1)).toBe("/api/wallet/swap/quote?from=XLM&php=100");
    await userEvent.click(screen.getByRole("button", { name: "Swap to USDC" }));
    await screen.findByRole("alert");
    expect(sent).toMatchObject([{ from: "XLM", amount: "8.0000000", minReceived: "1.6830000" }]);
  });

  it("starts the number again when what it counts changes", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(refusedWith("No price."));
    render(<SwapPanel balances={BALANCES} rates={RATES} usdcOn />);
    await userEvent.type(screen.getByLabelText("Amount in XLM"), "5");
    await userEvent.click(screen.getByRole("radio", { name: "PHP" }));
    expect(screen.getByLabelText("Amount in PHP")).toHaveValue("");

    // Pesos stay pesos when only the coin changes.
    await userEvent.type(screen.getByLabelText("Amount in PHP"), "50");
    await userEvent.click(screen.getByRole("radio", { name: /2.0000000 USDC/ }));
    expect(screen.getByLabelText("Amount in PHP")).toHaveValue("50");
    await userEvent.click(screen.getByRole("radio", { name: "USDC" }));
    expect(screen.getByLabelText("Amount in USDC")).toHaveValue("");
  });

  it("offers no pesos while there is no peso price", () => {
    render(<SwapPanel balances={BALANCES} rates={{ XLM: null, USDC: null }} usdcOn />);
    expect(screen.getByLabelText("Amount in XLM")).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "PHP" })).not.toBeInTheDocument();
    expect(screen.queryByText(/₱/)).not.toBeInTheDocument();
  });

  it("shows why there is no price and keeps the button off", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      refusedWith("There are no offers to swap this amount right now. Try a smaller amount."),
    );
    render(<SwapPanel balances={BALANCES} rates={RATES} usdcOn />);
    await userEvent.type(screen.getByLabelText("Amount in XLM"), "999999");
    expect(await screen.findByText(/There are no offers to swap this amount/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Swap to USDC" })).toBeDisabled();
  });

  it("shows the reason when the swap is refused", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
      String(url).startsWith("/api/wallet/swap/quote")
        ? ok({
            from: "XLM",
            to: "USDC",
            mode: "strict_send",
            amount: "10.0000000",
            estimated: "9.4458598",
            minReceived: "9.3514012",
          })
        : refusedWith("The price changed. Check the new amount and swap again.", "price_changed"),
    );
    render(<SwapPanel balances={BALANCES} rates={RATES} usdcOn />);
    await userEvent.type(screen.getByLabelText("Amount in XLM"), "10");
    await screen.findByText("9.3514012 USDC");
    await userEvent.click(screen.getByRole("button", { name: "Swap to USDC" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/The price changed/));
  });

  it.each([
    [
      "the connection drops",
      () => {
        throw new TypeError("Failed to fetch");
      },
    ],
    ["the server answers with an error page", () => gateway],
  ])("asks about the same swap again when %s, and can start no other", async (_why, lost) => {
    const asked = mockSwaps([
      lost,
      () => refusedWith("Too many requests.", undefined, 429),
      () => refusedWith("We are still working on this swap.", "in_progress"),
      () => ok(SWAPPED),
    ]);
    await swapTenXlm();

    expect(await screen.findByRole("alert")).toHaveTextContent(/It cannot swap twice/);
    expect(screen.queryByRole("button", { name: "Swap to USDC" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start a new swap" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Amount in XLM")).toBeDisabled();

    // Turned away at the door: the first swap is still not accounted for.
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Too many requests."));

    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/still working on/));

    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText(/Swapped 10.0000000 XLM/)).toBeInTheDocument();
    expect(asked).toHaveLength(4);
    expect(new Set(asked.map((a) => JSON.stringify(a))).size).toBe(1);
  });

  it("lets a swap the server keeps on hold be checked again, or left for a new one", async () => {
    mockSwaps([() => refusedWith("We could not confirm your swap yet.", "unconfirmed")]);
    await swapTenXlm();
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not confirm your swap yet/);
    expect(screen.getByRole("button", { name: "Check again" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Start a new swap" }));
    expect(screen.getByLabelText("Amount in XLM")).toBeEnabled();
    expect(screen.getByLabelText("Amount in XLM")).toHaveValue("");
  });

  it("names a new swap after one that failed for good", async () => {
    const asked = mockSwaps([() => refusedWith("The swap failed.", "failed"), () => ok(SWAPPED)]);
    await swapTenXlm();
    await screen.findByText("The swap failed.");
    await waitFor(() => expect(screen.getByRole("button", { name: "Swap to USDC" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Swap to USDC" }));
    await screen.findByText(/Swapped 10.0000000 XLM/);
    expect(asked[0]!.requestId).not.toBe(asked[1]!.requestId);
  });
});
