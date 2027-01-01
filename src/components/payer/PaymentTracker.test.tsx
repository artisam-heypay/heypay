import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

const { push, refresh, pathname } = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
  pathname: { current: "/payer/pay/p1/confirm" },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh }),
  usePathname: () => pathname.current,
}));

import { PaymentTrackerProvider, usePaymentTracker } from "./PaymentTracker";

const PAYMENT = { paymentId: "p1", merchantName: "Sari Store", amountPhpDisplay: "₱500.00" };

const stillQuoted = vi.fn();

function Confirm() {
  const tracker = usePaymentTracker();
  return (
    <>
      <button onClick={() => tracker.show(PAYMENT)}>show</button>
      <button onClick={() => tracker.follow("STELLAR_SUBMITTED")}>follow</button>
      <button onClick={() => tracker.fail("Insufficient balance.")}>fail</button>
      <button
        onClick={() =>
          tracker.follow("AUTHORIZED", "p1", { reconnecting: true, onStillQuoted: stillQuoted })
        }
      >
        reconnect
      </button>
    </>
  );
}

function mockStatus(status: string, failureReason: string | null = null) {
  vi.mocked(fetch).mockResolvedValue({
    ok: true,
    json: async () => ({ payment: { status, failureReason } }),
  } as Response);
}

/**
 * A payment held in the escrow; `secondsLeft` 0 means its deadline has passed.
 * `waitingOnPayout` is a bank transfer in progress that cannot be stopped.
 */
function mockEscrowed(status: string, secondsLeft: number, waitingOnPayout = false) {
  let refunded = false;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (init?.method === "POST") {
      refunded = true;
      return {
        ok: true,
        json: async () => ({
          status: "REFUND_PENDING",
          failureReason: "Escrow deadline passed before the payment settled",
        }),
      } as Response;
    }
    const now = refunded ? "REFUND_PENDING" : status;
    const payment = String(url).endsWith("?escrow=1")
      ? {
          status: now,
          asset: "XLM",
          escrowed: true,
          // Once the payer has taken it back there is nothing left to refund.
          escrowRefund: refunded
            ? null
            : {
                available: secondsLeft === 0 && !waitingOnPayout,
                secondsUntilAvailable: secondsLeft,
                waitingOnPayout,
              },
        }
      : { status: now, failureReason: null };
    return { ok: true, json: async () => ({ payment }) } as Response;
  });
}

/** Lets the pending poll finish, then runs the next one. */
async function nextPoll() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
}

async function startFollowing() {
  render(
    <PaymentTrackerProvider userId="u1">
      <Confirm />
    </PaymentTrackerProvider>,
  );
  fireEvent.click(screen.getByText("show"));
  await act(async () => {
    fireEvent.click(screen.getByText("follow"));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn());
  mockStatus("STELLAR_SUBMITTED");
  sessionStorage.clear();
  push.mockClear();
  refresh.mockClear();
  pathname.current = "/payer/pay/p1/confirm";
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("PaymentTracker", () => {
  it("shows the progress overlay and follows the payment once it is confirmed", async () => {
    await startFollowing();

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("Processing payment…")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/payments/p1");
  });

  describe("when the confirm's answer was lost", () => {
    async function reconnect() {
      mockStatus("QUOTED");
      await startFollowing();
      stillQuoted.mockClear();
      await act(async () => {
        fireEvent.click(screen.getByText("show"));
        fireEvent.click(screen.getByText("reconnect"));
      });
    }

    it("follows a payment the server takes a few seconds later", async () => {
      await reconnect();
      for (let i = 0; i < 4; i++) await nextPoll();
      mockStatus("AUTHORIZED");
      for (let i = 0; i < 10; i++) await nextPoll();
      expect(stillQuoted).not.toHaveBeenCalled();
    });

    it("gives the payment back to the payer once it has stayed unconfirmed for a while", async () => {
      await reconnect();
      for (let i = 0; i < 6; i++) await nextPoll();
      expect(stillQuoted).not.toHaveBeenCalled();
      for (let i = 0; i < 3; i++) await nextPoll();
      expect(stillQuoted).toHaveBeenCalledTimes(1);
    });
  });

  it("minimizes to a bar, sends the payer to their history and keeps following", async () => {
    await startFollowing();
    fireEvent.click(screen.getByRole("button", { name: /Minimize/ }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(push).toHaveBeenCalledWith("/payer/transactions");
    const bar = screen.getByRole("button", { name: "Show payment progress" });
    expect(bar).toHaveTextContent("₱500.00 to Sari Store");
    expect(bar).toHaveTextContent("Sending crypto to HeyPay");

    mockStatus("PAYOUT_SUBMITTED");
    await nextPoll();
    expect(bar).toHaveTextContent("Paying the merchant in PHP");
    expect(refresh).toHaveBeenCalled(); // the history rows behind it are reloaded
  });

  it("opens in full again by itself when the payment settles", async () => {
    await startFollowing();
    fireEvent.click(screen.getByRole("button", { name: /Minimize/ }));

    mockStatus("SETTLED");
    await nextPoll();

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: /₱500\.00 sent to Sari Store/ }),
    ).toBeInTheDocument();
    // Settled is final: nothing more to ask.
    const calls = vi.mocked(fetch).mock.calls.length;
    await nextPoll();
    expect(fetch).toHaveBeenCalledTimes(calls);
  });

  it("opens in full again when the payment fails", async () => {
    await startFollowing();
    fireEvent.click(screen.getByRole("button", { name: /Minimize/ }));

    mockStatus("REFUND_PENDING", "Payout disb-1 failed");
    await nextPoll();

    expect(screen.getByRole("heading", { name: "Payment didn't go through" })).toBeInTheDocument();
    expect(screen.getByText(/is being returned to your wallet/)).toBeInTheDocument();
    // The server's reason is for admins, not the payer.
    expect(screen.queryByText("Payout disb-1 failed")).not.toBeInTheDocument();
  });

  it("expands when the bar is pressed", async () => {
    await startFollowing();
    fireEvent.click(screen.getByRole("button", { name: /Minimize/ }));
    fireEvent.click(screen.getByRole("button", { name: "Show payment progress" }));

    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("goes away when the payer leaves the result screen", async () => {
    mockStatus("SETTLED");
    await startFollowing();
    fireEvent.click(screen.getByRole("link", { name: "Done" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(sessionStorage.getItem("heypay:tracked-payment")).toBeNull();
  });

  it("shows a payment that could not be confirmed as failed, without polling", async () => {
    render(
      <PaymentTrackerProvider userId="u1">
        <Confirm />
      </PaymentTrackerProvider>,
    );
    fireEvent.click(screen.getByText("show"));
    fireEvent.click(screen.getByText("fail"));

    expect(screen.getByText("Insufficient balance.")).toBeInTheDocument();
    await nextPoll();
    expect(fetch).not.toHaveBeenCalled();
  });

  describe("escrow deadline", () => {
    it("offers the refund on the progress screen once the deadline has passed", async () => {
      mockEscrowed("PAYOUT_SUBMITTED", 0);
      await startFollowing();
      await nextPoll();

      // No longer shown as loading: a red, stopped state with the way out.
      expect(screen.queryByText("Processing payment…")).not.toBeInTheDocument();
      const heading = screen.getByRole("alert");
      expect(heading).toHaveTextContent("Payment not completed in time");
      expect(heading.className).toContain("text-error");

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Refund from escrow" }));
      });
      expect(fetch).toHaveBeenCalledWith("/api/payments/p1/escrow-refund", { method: "POST" });
      // The result shows at once, without waiting for the next status poll.
      expect(screen.queryByRole("button", { name: "Refund from escrow" })).not.toBeInTheDocument();
      expect(
        screen.getByRole("heading", { name: "Payment didn't go through" }),
      ).toBeInTheDocument();
      expect(screen.getByText(/is being returned to your wallet/)).toBeInTheDocument();
      expect(screen.queryByText(/Escrow deadline passed/)).not.toBeInTheDocument();
    });

    it("opens a minimized payment in full when the deadline passes", async () => {
      mockEscrowed("PAYOUT_SUBMITTED", 60);
      await startFollowing();
      await nextPoll();
      fireEvent.click(screen.getByRole("button", { name: /Minimize/ }));
      expect(screen.queryByText(/was not completed in time/)).not.toBeInTheDocument();

      // Asked again when the deadline is due.
      mockEscrowed("PAYOUT_SUBMITTED", 0);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(66_000);
      });

      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Refund from escrow" })).toBeInTheDocument();
    });

    it("says so on the bar when the payer minimizes it again", async () => {
      mockEscrowed("PAYOUT_SUBMITTED", 0);
      await startFollowing();
      await nextPoll();
      fireEvent.click(screen.getByRole("button", { name: /Minimize/ }));

      expect(screen.getByRole("button", { name: "Show payment progress" })).toHaveTextContent(
        "Not completed in time. Tap to refund.",
      );
    });

    it("offers no refund while the bank transfer is in progress and can't be stopped", async () => {
      mockEscrowed("PAYOUT_SUBMITTED", 0, true);
      await startFollowing();
      await nextPoll();

      // Still a payment in progress, with the reason it cannot be refunded yet.
      expect(screen.getByText("Processing payment…")).toBeInTheDocument();
      expect(screen.getByText(/already on its way and can't be stopped/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Refund from escrow" })).not.toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();

      // It keeps asking, and offers the refund once the transfer was stopped.
      mockEscrowed("REFUND_PENDING", 0);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(31_000);
      });
      expect(screen.getByRole("button", { name: "Refund from escrow" })).toBeInTheDocument();
    });

    it("says a cancelled payment can't proceed, and offers the refund", async () => {
      mockEscrowed("REFUND_PENDING", 0);
      await startFollowing();
      await nextPoll();

      expect(
        screen.getByRole("heading", { name: "Payment didn't go through" }),
      ).toBeInTheDocument();
      expect(screen.getByText(/was not completed in time and can't proceed/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Refund from escrow" })).toBeInTheDocument();
    });

    it("offers nothing for a payment that is not held in the escrow", async () => {
      mockStatus("PAYOUT_SUBMITTED");
      await startFollowing();
      await nextPoll();
      await nextPoll();

      expect(screen.queryByRole("button", { name: "Refund from escrow" })).not.toBeInTheDocument();
      const escrowCalls = vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => String(url).endsWith("?escrow=1"));
      expect(escrowCalls).toHaveLength(1); // asked once, not on every status poll
    });
  });

  it("picks a minimized payment back up after a page load", async () => {
    pathname.current = "/payer/transactions";
    sessionStorage.setItem(
      "heypay:tracked-payment",
      JSON.stringify({
        ...PAYMENT,
        status: "PAYOUT_SUBMITTED",
        failureReason: null,
        following: true,
        minimized: true,
        ownerId: "u1",
      }),
    );
    mockStatus("PAYOUT_SUBMITTED");

    await act(async () => {
      render(
        <PaymentTrackerProvider userId="u1">
          <p>history</p>
        </PaymentTrackerProvider>,
      );
    });

    expect(screen.getByRole("button", { name: "Show payment progress" })).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/payments/p1");
  });

  it("does not pick up another account's payment after a log out in the same tab", async () => {
    pathname.current = "/payer/dashboard";
    sessionStorage.setItem(
      "heypay:tracked-payment",
      JSON.stringify({
        ...PAYMENT,
        status: "STELLAR_SUBMITTED",
        failureReason: null,
        following: true,
        minimized: true,
        ownerId: "someone-else",
      }),
    );

    await act(async () => {
      render(
        <PaymentTrackerProvider userId="u1">
          <p>dashboard</p>
        </PaymentTrackerProvider>,
      );
    });

    expect(screen.queryByRole("button", { name: "Show payment progress" })).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("heypay:tracked-payment")).toBeNull();
  });

  it("stops following a payment the server will not show this payer", async () => {
    await startFollowing();
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({}),
    } as Response);

    expect(screen.getByRole("button", { name: "Minimize" })).toBeInTheDocument();

    await nextPoll();

    expect(screen.queryByRole("button", { name: "Minimize" })).not.toBeInTheDocument();
    expect(sessionStorage.getItem("heypay:tracked-payment")).toBeNull();
  });
});
