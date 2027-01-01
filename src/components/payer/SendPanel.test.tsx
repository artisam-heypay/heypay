import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SendPanel, type SendAssetSummary } from "./SendPanel";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const DEST = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const OWN_ADDR = "GDY2RNPWRZCEROBS2YJIHG7QDXVJ7VNF7XTFL2R4GJO4OAWI3LQ7UBH6";
const TX_URL = "https://stellar.expert/explorer/testnet/tx/deadbeef";

const ASSETS: SendAssetSummary[] = [
  { asset: "XLM", available: "100.0000000", max: "98.4999800" },
  { asset: "USDC", available: "25.0000000", max: "25.0000000" },
];
const RATES = { XLM: "12.50000000", USDC: "58.00000000" };

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
const errRes = (status: number, error: { code?: string; message: string; details?: object }) =>
  ({ ok: false, status, json: async () => ({ error }) }) as Response;

function renderPanel(over: Partial<React.ComponentProps<typeof SendPanel>> = {}) {
  return render(
    <SendPanel
      assets={ASSETS}
      rates={RATES}
      lockedXlm="1.5000000"
      proof="password"
      username="ana"
      recentSends={[]}
      {...over}
    />,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  refresh.mockClear();
});

describe("SendPanel", () => {
  it("asks Google users with an older sign-in to confirm with Google and return to /payer/send", () => {
    renderPanel({ proof: "google", googleNotice: "Google sign-in was cancelled." });
    expect(screen.getByRole("heading", { name: "Confirm it's you" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Google sign-in was cancelled.");
    expect(screen.getByRole("link", { name: /Continue with Google/ })).toHaveAttribute(
      "href",
      "/api/auth/google/start?confirm=1&returnTo=%2Fpayer%2Fsend",
    );
    expect(screen.queryByLabelText(/Amount in/)).not.toBeInTheDocument();
  });

  it("never disables Review for bad input, validates on blur/submit, and focuses the first bad field", async () => {
    const user = userEvent.setup();
    renderPanel();

    const amountInput = screen.getByLabelText("Amount in XLM");
    const destInput = screen.getByLabelText("Stellar address");
    const reviewBtn = screen.getByRole("button", { name: "Review" });

    expect(reviewBtn).toBeEnabled();

    // Typing an incomplete address does not yell while typing; leaving it shows the error.
    await user.type(destInput, "GBAD");
    expect(screen.queryByText(/not a Stellar address/)).not.toBeInTheDocument();
    await user.tab();
    expect(screen.getByText(/not a Stellar address/)).toBeInTheDocument();
    expect(destInput).toHaveAttribute("aria-invalid", "true");

    // Submitting with empty amount + bad address shows both errors and focuses amount first.
    await user.click(reviewBtn);
    expect(screen.getByText("Enter an amount.")).toBeInTheDocument();
    expect(amountInput).toHaveFocus();

    // Fixing amount clears its error as the user types.
    await user.type(amountInput, "10");
    expect(screen.queryByText("Enter an amount.")).not.toBeInTheDocument();
  });

  it("fills Max, fills the connected own wallet, and offers Text/Number (ID) only for numeric memos", async () => {
    const user = userEvent.setup();
    renderPanel({ ownWallet: { address: OWN_ADDR, name: "Freighter" } });

    await user.click(screen.getByRole("button", { name: "Max" }));
    expect(screen.getByLabelText("Amount in XLM")).toHaveValue("98.49998");
    expect(screen.getByText(/≈ ₱1,231\.25/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Use my Freighter address/ }));
    expect(screen.getByLabelText("Stellar address")).toHaveValue(OWN_ADDR);

    const memoInput = screen.getByLabelText("Memo (optional)");
    expect(screen.queryByRole("radio", { name: "Number (ID)" })).not.toBeInTheDocument();
    await user.type(memoInput, "123456");
    expect(screen.getByRole("radio", { name: "Text" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Number (ID)" })).toBeInTheDocument();

    await user.type(memoInput, "abc");
    expect(screen.queryByRole("radio", { name: "Number (ID)" })).not.toBeInTheDocument();
  });

  it("routes server refusals from check to the matching field and focuses it", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      errRes(409, {
        message: "This address needs a memo.",
        details: { reason: "memo_required" },
      }),
    );

    renderPanel();
    await user.type(screen.getByLabelText("Amount in XLM"), "10");
    await user.type(screen.getByLabelText("Stellar address"), DEST);
    await user.click(screen.getByRole("button", { name: "Review" }));

    expect(await screen.findByText("This address needs a memo.")).toBeInTheDocument();
    const memoInput = screen.getByLabelText("Memo (optional)");
    expect(memoInput).toHaveAttribute("aria-invalid", "true");
    await waitFor(() => expect(memoInput).toHaveFocus());
  });

  it("walks through Review in place, Back, wrong password, and Done with View transaction", async () => {
    const user = userEvent.setup();
    const bodies: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const parsed = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(parsed);
      if (String(url) === "/api/wallet/send/check") {
        return ok({
          asset: "XLM",
          amount: "10.0000000",
          destination: DEST,
          memo: null,
          feeXlm: "0.0000100",
          opensAccount: true,
        });
      }
      if (parsed.password === "wrong") {
        return errRes(401, { code: "WRONG_PASSWORD", message: "That password is incorrect." });
      }
      return ok({
        txHash: "deadbeef",
        txUrl: TX_URL,
        asset: "XLM",
        amount: "10.0000000",
        destination: DEST,
      });
    });

    renderPanel();
    await user.type(screen.getByLabelText("Amount in XLM"), "10");
    await user.type(screen.getByLabelText("Stellar address"), `  ${DEST}  `);
    await user.click(screen.getByRole("button", { name: "Review" }));

    // Review shows exact amount, full address for screen readers, opensAccount, no-memo warning, and trimmed button label.
    const reviewHeading = await screen.findByRole("heading", { name: "Review send" });
    expect(reviewHeading).toHaveFocus();
    expect(screen.getByText("10.0000000 XLM")).toBeInTheDocument();
    expect(screen.getByText(DEST)).toBeInTheDocument();
    expect(screen.getByText("This opens a new Stellar account.")).toBeInTheDocument();
    expect(screen.getByText(/No memo added/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send 10 XLM" })).toBeInTheDocument();

    // Back returns to the form with everything preserved.
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByLabelText("Amount in XLM")).toHaveValue("10");
    expect(screen.getByLabelText("Stellar address")).toHaveValue(DEST);

    // Go back into Review.
    await user.click(screen.getByRole("button", { name: "Review" }));
    await screen.findByRole("heading", { name: "Review send" });

    // Wrong password clears the input, focuses it, and keeps the review open.
    const pw = screen.getByLabelText("Password");
    await user.type(pw, "wrong");
    await user.click(screen.getByRole("button", { name: "Send 10 XLM" }));
    expect(await screen.findByText("That password is incorrect.")).toBeInTheDocument();
    expect(pw).toHaveValue("");
    await waitFor(() => expect(pw).toHaveFocus());

    // Correct password completes the send.
    await user.type(pw, "right-password");
    await user.click(screen.getByRole("button", { name: "Send 10 XLM" }));

    const doneHeading = await screen.findByRole("heading", { name: "Sent 10 XLM" });
    expect(doneHeading).toHaveFocus();
    expect(screen.getByText("GBBD…FLA5")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /View transaction/ })).toHaveAttribute("href", TX_URL);
    expect(refresh).toHaveBeenCalled();

    // Send again resets the form cleanly.
    await user.click(screen.getByRole("button", { name: "Send again" }));
    expect(screen.getByLabelText("Amount in XLM")).toHaveValue("");
    expect(screen.getByLabelText("Stellar address")).toHaveValue("");
  });

  const CHECKED = {
    asset: "XLM",
    amount: "5.0000000",
    destination: DEST,
    memo: null,
    feeXlm: "0.0000100",
    opensAccount: false,
  };
  const SENT = { ...CHECKED, txHash: "deadbeef", txUrl: TX_URL };
  const gateway = { ok: false, status: 502, json: async () => JSON.parse("<html>") } as Response;
  const lostConnection = () => {
    throw new TypeError("Failed to fetch");
  };

  /** Passes every check, and answers each send with the next of `answers`; returns the ids asked for. */
  function mockSends(answers: (() => Response)[]) {
    const requestIds: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (String(url) === "/api/wallet/send/check") return ok(CHECKED);
      requestIds.push((JSON.parse(String(init?.body)) as { requestId: string }).requestId);
      return answers.shift()!();
    });
    return requestIds;
  }

  async function sendFive() {
    await userEvent.type(screen.getByLabelText("Amount in XLM"), "5");
    await userEvent.type(screen.getByLabelText("Stellar address"), DEST);
    await userEvent.click(screen.getByRole("button", { name: "Review" }));
    await userEvent.click(await screen.findByRole("button", { name: "Send 5 XLM" }));
  }

  it.each([
    ["the connection drops", lostConnection],
    ["the server answers with an error page", () => gateway],
    ["the server fails", () => errRes(500, { code: "INTERNAL", message: "Something went wrong" })],
  ])("asks about the same send again when %s, and offers no way to a second", async (_w, lost) => {
    const requestIds = mockSends([
      lost,
      () => errRes(429, { code: "RATE_LIMITED", message: "Too many requests." }),
      () => errRes(409, { message: "Still working on it.", details: { reason: "in_progress" } }),
      () => ok(SENT),
    ]);
    renderPanel({ proof: "none" });
    await sendFive();

    expect(await screen.findByRole("alert")).toHaveTextContent(/It cannot send twice/);
    expect(screen.queryByRole("button", { name: "Back" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send 5 XLM" })).not.toBeInTheDocument();

    // Turned away at the door: the first send is still not accounted for.
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Too many requests."));
    expect(screen.queryByRole("button", { name: "Back" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("Still working on it."),
    );

    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByRole("heading", { name: "Sent 5 XLM" })).toBeInTheDocument();
    expect(requestIds).toHaveLength(4);
    expect(new Set(requestIds).size).toBe(1);
  });

  it("points to Recent sends when Google has to confirm before a lost send can be checked", async () => {
    mockSends([
      lostConnection,
      () => errRes(403, { code: "CONFIRM_WITH_GOOGLE", message: "Confirm with Google." }),
    ]);
    renderPanel({ proof: "none" });
    await sendFive();
    await userEvent.click(await screen.findByRole("button", { name: "Check again" }));
    expect(await screen.findByRole("status")).toHaveTextContent(/Check Recent sends before/);
    expect(screen.queryByRole("heading", { name: "Confirm it's you" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Start a new send" }));
    expect(screen.getByRole("heading", { name: "Confirm it's you" })).toBeInTheDocument();
  });

  it.each(["failed", "request_reused"])(
    "goes back to the form as typed after %s, and the next send is a new one",
    async (reason) => {
      const requestIds = mockSends([
        () => errRes(409, { message: "It was not sent.", details: { reason } }),
        () => ok(SENT),
      ]);
      renderPanel({ proof: "none" });
      await sendFive();
      expect(await screen.findByRole("alert")).toHaveTextContent("It was not sent.");
      expect(screen.getByLabelText("Amount in XLM")).toHaveValue("5");
      expect(screen.getByLabelText("Stellar address")).toHaveValue(DEST);

      await userEvent.click(screen.getByRole("button", { name: "Review" }));
      await userEvent.click(await screen.findByRole("button", { name: "Send 5 XLM" }));
      await screen.findByRole("heading", { name: "Sent 5 XLM" });
      expect(requestIds[0]).not.toBe(requestIds[1]);
    },
  );

  it.each([
    ["the result", () => ok(SENT), "Sent 5 XLM"],
    ["a send still being checked", lostConnection, "Review send"],
  ])(
    "keeps %s on screen when the Google sign-in runs out meanwhile",
    async (_what, answer, heading) => {
      mockSends([answer]);
      const { rerender } = renderPanel({ proof: "none" });
      await sendFive();
      await waitFor(() => expect(refresh).toHaveBeenCalled());
      rerender(
        <SendPanel
          assets={ASSETS}
          rates={RATES}
          lockedXlm="1.5000000"
          proof="google"
          username="ana"
          recentSends={[]}
        />,
      );
      expect(await screen.findByRole("heading", { name: heading })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Confirm it's you" })).not.toBeInTheDocument();
    },
  );

  it("says why a send failed next to the Google step when that is what comes next", async () => {
    mockSends([() => errRes(409, { message: "It was not sent.", details: { reason: "failed" } })]);
    const { rerender } = renderPanel({ proof: "none" });
    await sendFive();
    await screen.findByText("It was not sent.");
    rerender(
      <SendPanel
        assets={ASSETS}
        rates={RATES}
        lockedXlm="1.5000000"
        proof="google"
        username="ana"
        recentSends={[]}
      />,
    );
    expect(await screen.findByRole("heading", { name: "Confirm it's you" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("It was not sent.");
  });

  it("hides the send button and shows a Checking status when the server answers unconfirmed", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (String(url) === "/api/wallet/send/check") {
        return ok({
          asset: "XLM",
          amount: "5.0000000",
          destination: DEST,
          memo: null,
          feeXlm: "0.0000100",
          opensAccount: false,
        });
      }
      return errRes(409, {
        message: "We could not confirm your send yet. The amount is on hold while we check it.",
        details: { reason: "unconfirmed" },
      });
    });

    renderPanel({ proof: "none" });
    await user.type(screen.getByLabelText("Amount in XLM"), "5");
    await user.type(screen.getByLabelText("Stellar address"), DEST);
    await user.click(screen.getByRole("button", { name: "Review" }));
    await screen.findByRole("heading", { name: "Review send" });

    await user.click(screen.getByRole("button", { name: "Send 5 XLM" }));
    expect(await screen.findByRole("status")).toHaveTextContent(/could not confirm your send yet/);
    expect(screen.queryByRole("button", { name: "Send 5 XLM" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start a new send" })).toBeInTheDocument();
    expect(refresh).toHaveBeenCalled();
  });
});
