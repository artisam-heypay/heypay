import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { push, jsQR } = vi.hoisted(() => ({ push: vi.fn(), jsQR: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
// Reading a real code is jsQR's job: each test says what the image or frame "contains".
vi.mock("jsqr", () => ({ default: jsQR }));

import { Scanner } from "./Scanner";

type Reply = { status: number; body: unknown };
const refused = (status: number, message: string, details?: Record<string, string>): Reply => ({
  status,
  body: { error: { code: "REFUSED", message, details } },
});
const DECODED: Reply = {
  status: 200,
  body: { merchant: { id: "m1" }, decoded: { amountPhp: "100.00" } },
};

/** Answers each request from the first reply queued for its path. */
function mockApi(replies: Record<string, Reply[]>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const reply = replies[String(input)]?.shift() ?? { status: 200, body: {} };
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
}

/** The body of each quote request, in order. */
function quotes(fetchMock: ReturnType<typeof mockApi>): Record<string, unknown>[] {
  return fetchMock.mock.calls
    .filter(([url]) => url === "/api/payments/quote")
    .map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);
}

async function uploadQr() {
  const file = new File(["png"], "qr.png", { type: "image/png" });
  await userEvent.upload(screen.getByLabelText(/Upload image/), file);
}

beforeEach(() => {
  vi.clearAllMocks();
  jsQR.mockReturnValue({ data: "QRPH-RAW" });
  // jsdom neither loads images nor draws on a canvas: stand in for both.
  vi.stubGlobal(
    "Image",
    class {
      onload: (() => void) | null = null;
      width = 1;
      height = 1;
      set src(_url: string) {
        queueMicrotask(() => this.onload?.());
      }
    },
  );
  vi.stubGlobal("URL", { ...URL, createObjectURL: () => "blob:qr", revokeObjectURL: () => {} });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: () => {},
    getImageData: () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 }),
  } as unknown as CanvasRenderingContext2D);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Scanner", () => {
  it("goes to the confirm screen when the payment can be started", async () => {
    const fetchMock = mockApi({
      "/api/qrph/decode": [DECODED],
      "/api/payments/quote": [{ status: 200, body: { paymentId: "p1" } }],
    });
    render(<Scanner />);
    await uploadQr();

    await waitFor(() => expect(push).toHaveBeenCalledWith("/payer/pay/p1/confirm"));
    // No asset is named: the server starts it in the one the wallet can pay with.
    expect(quotes(fetchMock)).toEqual([
      { merchantId: "m1", amountPhp: "100.00", chooseAsset: true },
    ]);
  });

  it("asks which coin to pay with when the wallet can pay in either", async () => {
    const fetchMock = mockApi({
      "/api/qrph/decode": [DECODED],
      "/api/payments/quote": [
        {
          status: 200,
          body: {
            choose: [
              { asset: "XLM", amountAsset: "8.3333334", available: "100.0000000" },
              { asset: "USDC", amountAsset: "1.6041066", available: "50.0000000" },
            ],
          },
        },
        { status: 200, body: { paymentId: "p4" } },
      ],
    });
    render(<Scanner />);
    await uploadQr();

    const usdc = await screen.findByRole("button", { name: "USDC, about 1.6041066 USDC" });
    expect(screen.getByRole("heading", { name: "Pay ₱100.00" })).toBeInTheDocument();
    expect(screen.getByText("Uses 3% of your USDC")).toBeInTheDocument();
    // The code carried the amount, so the way back is to scan again.
    expect(screen.getByRole("button", { name: "Scan again" })).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled(); // no price is locked until the payer picks
    await userEvent.click(usdc);

    await waitFor(() => expect(push).toHaveBeenCalledWith("/payer/pay/p4/confirm"));
    expect(quotes(fetchMock)[1]).toEqual({ merchantId: "m1", amountPhp: "100.00", asset: "USDC" });
  });

  it("says why a payment could not be started, and what to do about it", async () => {
    mockApi({
      "/api/qrph/decode": [DECODED],
      "/api/payments/quote": [
        refused(409, "Not enough XLM — add more.", {
          reason: "insufficient_balance",
          asset: "XLM",
        }),
      ],
    });
    render(<Scanner />);
    await uploadQr();

    expect(await screen.findByRole("alert")).toHaveTextContent("Not enough XLM — add more.");
    expect(screen.getByRole("link", { name: "Add XLM" })).toHaveAttribute(
      "href",
      "/payer/prefund?asset=XLM",
    );
    expect(screen.queryByText(/Could not start payment/)).not.toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  it("offers the free test XLM to a payer short of XLM, then tries the same payment again", async () => {
    const fetchMock = mockApi({
      "/api/qrph/decode": [DECODED],
      "/api/payments/quote": [
        refused(409, "Not enough XLM — add more.", {
          reason: "insufficient_balance",
          asset: "XLM",
        }),
        { status: 200, body: { paymentId: "p3" } },
      ],
      "/api/wallet/faucet": [{ status: 200, body: { txUrl: "" } }],
    });
    render(<Scanner faucetXlm="20.0000000" />);
    await uploadQr();

    await userEvent.click(await screen.findByRole("button", { name: "Claim 20 XLM" }));
    expect(await screen.findByText(/20 XLM is on its way/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/payer/pay/p3/confirm"));
    expect(quotes(fetchMock)[1]).toEqual({ merchantId: "m1", amountPhp: "100.00", asset: "XLM" });
  });

  it("offers no free test XLM when the payer has claimed it", async () => {
    mockApi({
      "/api/qrph/decode": [DECODED],
      "/api/payments/quote": [
        refused(409, "Not enough XLM — add more.", {
          reason: "insufficient_balance",
          asset: "XLM",
        }),
      ],
    });
    render(<Scanner />);
    await uploadQr();

    expect(await screen.findByRole("alert")).toHaveTextContent("Not enough XLM — add more.");
    expect(screen.queryByRole("button", { name: /Claim/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("offers the asset the wallet does hold, and starts the payment in it", async () => {
    const fetchMock = mockApi({
      "/api/qrph/decode": [DECODED],
      "/api/payments/quote": [
        refused(409, "Not enough XLM — add more or pay with USDC.", {
          reason: "insufficient_balance",
          asset: "XLM",
          payWith: "USDC",
        }),
        { status: 200, body: { paymentId: "p2" } },
      ],
    });
    render(<Scanner />);
    await uploadQr();

    await userEvent.click(await screen.findByRole("button", { name: "Pay with USDC" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/payer/pay/p2/confirm"));
    expect(quotes(fetchMock)[1]).toEqual({ merchantId: "m1", amountPhp: "100.00", asset: "USDC" });
  });

  it("gives the reason when the other asset cannot pay either", async () => {
    mockApi({
      "/api/qrph/decode": [DECODED],
      "/api/payments/quote": [
        refused(409, "Not enough XLM — add more or pay with USDC.", {
          reason: "insufficient_balance",
          asset: "XLM",
          payWith: "USDC",
        }),
        refused(409, "Not enough XLM for the network fee — add about 0.21 XLM.", {
          reason: "insufficient_fee",
          asset: "USDC",
          feeXlm: "0.21",
        }),
      ],
    });
    render(<Scanner />);
    await uploadQr();
    await userEvent.click(await screen.findByRole("button", { name: "Pay with USDC" }));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Not enough XLM for the network fee — add about 0.21 XLM.",
      ),
    );
    expect(screen.getByRole("link", { name: "Add XLM" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Pay with USDC" })).not.toBeInTheDocument();
  });

  it("shows the server's message for a failure that is not about the wallet", async () => {
    mockApi({
      "/api/qrph/decode": [DECODED],
      "/api/payments/quote": [refused(404, "merchant not available for payment")],
    });
    render(<Scanner />);
    await uploadQr();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "merchant not available for payment",
    );
  });

  it("lets a typed amount be changed after a refusal, without scanning again", async () => {
    const fetchMock = mockApi({
      "/api/qrph/decode": [{ status: 200, body: { merchant: { id: "m1" }, decoded: {} } }],
      "/api/payments/quote": [
        refused(400, "During the pilot, one payment can be up to ₱250.00.", {
          reason: "pilot_payment_limit",
        }),
        { status: 200, body: { paymentId: "p5" } },
      ],
    });
    render(<Scanner />);
    await uploadQr();
    await userEvent.type(await screen.findByLabelText(/Amount to pay/), "300");
    await userEvent.click(screen.getByRole("button", { name: /Continue/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("up to ₱250.00");

    const input = await screen.findByLabelText(/Amount to pay/);
    await userEvent.clear(input);
    await userEvent.type(input, "200");
    await userEvent.click(screen.getByRole("button", { name: /Continue/ }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/payer/pay/p5/confirm"));
    expect(quotes(fetchMock).map((q) => q.amountPhp)).toEqual(["300.00", "200.00"]);
  });

  it("says where the shop is, and puts the practice code away once a shop is found", async () => {
    mockApi({
      "/api/qrph/decode": [
        {
          status: 200,
          body: {
            merchant: {
              id: "m1",
              businessName: "Nena's Store",
              city: "Quezon City",
              logoKey: "k1",
            },
            decoded: { amountPhp: null },
          },
        },
      ],
    });
    const { container } = render(<Scanner testShop={<p>Practice code</p>} />);
    expect(screen.getByText("Practice code")).toBeInTheDocument();
    await uploadQr();

    expect(await screen.findByRole("heading", { name: "Pay Nena's Store" })).toBeInTheDocument();
    expect(screen.getByText("Quezon City")).toBeInTheDocument();
    expect(container.querySelector("img")).toHaveAttribute("src", "/api/merchant/logo/k1");
    expect(screen.queryByText("Practice code")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Scan again" }));
    expect(screen.getByText("Practice code")).toBeInTheDocument();
  });

  it("offers no amount to change when the code carried it", async () => {
    mockApi({
      "/api/qrph/decode": [DECODED],
      "/api/payments/quote": [refused(400, "Over the limit.")],
    });
    render(<Scanner />);
    await uploadQr();
    await screen.findByRole("alert");
    expect(screen.queryByRole("button", { name: "Change amount" })).not.toBeInTheDocument();
  });

  it("warns about a payee no shop stands behind, and quotes the code itself", async () => {
    const fetchMock = mockApi({
      "/api/qrph/decode": [
        {
          status: 200,
          body: {
            merchant: null,
            recipient: { name: "AN** T.", city: "MANILA", amountPhp: null, maxPhp: "100.00" },
            decoded: {},
          },
        },
      ],
      "/api/payments/quote": [{ status: 200, body: { paymentId: "p8" } }],
    });
    render(<Scanner maxPhp="250.00" />);
    await uploadQr();

    expect(await screen.findByRole("heading", { name: "Pay AN** T." })).toBeInTheDocument();
    expect(screen.getByText("MANILA")).toBeInTheDocument();
    expect(screen.getByText(/HeyPay has not verified this payee/)).toBeInTheDocument();
    // The code's own limit is lower than the page's.
    expect(screen.queryByRole("button", { name: "₱200" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "₱100" }));
    await userEvent.click(screen.getByRole("button", { name: /Continue/ }));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/payer/pay/p8/confirm"));
    expect(quotes(fetchMock)).toEqual([
      { qrRaw: "QRPH-RAW", amountPhp: "100.00", chooseAsset: true },
    ]);
  });

  it("says what is wrong with a code it cannot use", async () => {
    mockApi({
      "/api/qrph/decode": [refused(400, "This QR Ph code is damaged.")],
    });
    render(<Scanner />);
    await uploadQr();
    expect(await screen.findByText("This QR Ph code is damaged.")).toBeInTheDocument();
  });

  it("falls back to a plain message when the server gives none", async () => {
    mockApi({
      "/api/qrph/decode": [DECODED],
      "/api/payments/quote": [{ status: 502, body: null }],
    });
    render(<Scanner />);
    await uploadQr();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not start payment. Try again.",
    );
  });
});

describe("Scanner — every refusal has a way forward (#260)", () => {
  const OWN_SHORT =
    "Your wallet has 1.0000000 XLM to spend. This payment needs 8.3333334 XLM. Add XLM to it, then try again.";

  /** The body of each request to switch wallets, in order. */
  function walletSwitches(fetchMock: ReturnType<typeof mockApi>): unknown[] {
    return fetchMock.mock.calls
      .filter(([url]) => url === "/api/wallet/external")
      .map(([, init]) => ({ method: init?.method, body: JSON.parse(String(init?.body)) }));
  }

  async function refusedWith(reply: Reply, more: Record<string, Reply[]> = {}) {
    const fetchMock = mockApi({
      "/api/qrph/decode": [DECODED],
      "/api/payments/quote": [reply],
      ...more,
    });
    render(<Scanner />);
    await uploadQr();
    await screen.findByRole("alert");
    return fetchMock;
  }

  it("HeyPay wallet short of the network fee: links to add XLM", async () => {
    await refusedWith(
      refused(409, "Not enough XLM for the network fee — add about 0.21 XLM.", {
        reason: "insufficient_fee",
        asset: "USDC",
        feeXlm: "0.21",
      }),
    );
    expect(screen.getByRole("link", { name: "Add XLM" })).toHaveAttribute(
      "href",
      "/payer/prefund?asset=XLM",
    );
  });

  it("HeyPay wallet with no trustline: offers to turn the asset on", async () => {
    await refusedWith(
      refused(400, "Turn on USDC first.", { reason: "payer_no_trustline", asset: "USDC" }),
    );
    expect(screen.getByRole("button", { name: /Turn on USDC/ })).toBeInTheDocument();
  });

  it("own wallet short, HeyPay wallet can pay: offers the HeyPay wallet and a retry", async () => {
    await refusedWith(
      refused(409, OWN_SHORT, { reason: "own_wallet_short", asset: "XLM", heypayAsset: "XLM" }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(OWN_SHORT);
    expect(screen.getByRole("button", { name: "Use HeyPay wallet" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
    // Topping up the HeyPay wallet would not help: it is not the one paying.
    expect(screen.queryByRole("link", { name: /^Add / })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Wallet settings" })).not.toBeInTheDocument();
  });

  it("own wallet short, HeyPay wallet cannot pay either: links to wallet settings", async () => {
    await refusedWith(refused(409, OWN_SHORT, { reason: "own_wallet_short", asset: "XLM" }));
    expect(screen.getByRole("link", { name: "Wallet settings" })).toHaveAttribute(
      "href",
      "/payer/settings",
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Use HeyPay wallet" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Add / })).not.toBeInTheDocument();
  });

  it("own wallet short of the network fee: no HeyPay top-up, a way to settings", async () => {
    await refusedWith(
      refused(
        409,
        "Your wallet needs about 0.21 XLM for network fees on top of this payment. Add XLM to it, then try again.",
        { reason: "own_wallet_short_fee", asset: "USDC" },
      ),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Add XLM to it, then try again.");
    expect(screen.getByRole("link", { name: "Wallet settings" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
    expect(screen.queryByRole("link", { name: "Add XLM" })).not.toBeInTheDocument();
  });

  it("own wallet cannot hold the asset: no HeyPay turn-on button", async () => {
    await refusedWith(
      refused(409, "Your wallet cannot hold USDC on Testnet yet. Add USDC to it, then try again.", {
        reason: "own_wallet_cannot_hold",
        asset: "USDC",
        heypayAsset: "USDC",
      }),
    );
    expect(screen.queryByRole("button", { name: /Turn on/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Use HeyPay wallet" })).toBeEnabled();
  });

  it("switches to the HeyPay wallet, then starts the same payment again", async () => {
    const fetchMock = mockApi({
      "/api/qrph/decode": [DECODED],
      "/api/payments/quote": [
        refused(409, OWN_SHORT, { reason: "own_wallet_short", asset: "XLM", heypayAsset: "XLM" }),
        { status: 200, body: { paymentId: "p6" } },
      ],
      "/api/wallet/external": [{ status: 200, body: { walletMode: "CUSTODIAL" } }],
    });
    render(<Scanner />);
    await uploadQr();

    await userEvent.click(await screen.findByRole("button", { name: "Use HeyPay wallet" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/payer/pay/p6/confirm"));
    expect(walletSwitches(fetchMock)).toEqual([
      { method: "PATCH", body: { walletMode: "CUSTODIAL" } },
    ]);
    expect(quotes(fetchMock)).toHaveLength(2);
    expect(quotes(fetchMock)[1]).toEqual({
      merchantId: "m1",
      amountPhp: "100.00",
      chooseAsset: true,
    });
  });

  it("says so when the switch fails, and quotes nothing", async () => {
    const fetchMock = await refusedWith(
      refused(409, OWN_SHORT, { reason: "own_wallet_short", asset: "XLM", heypayAsset: "XLM" }),
      { "/api/wallet/external": [{ status: 500, body: null }] },
    );

    await userEvent.click(screen.getByRole("button", { name: "Use HeyPay wallet" }));

    expect(
      await screen.findByText("Could not switch to your HeyPay wallet. Try again."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Use HeyPay wallet" })).toBeEnabled();
    expect(quotes(fetchMock)).toHaveLength(1);
    expect(push).not.toHaveBeenCalled();
  });

  it("tries the same payment again", async () => {
    const fetchMock = mockApi({
      "/api/qrph/decode": [DECODED],
      "/api/payments/quote": [
        refused(409, OWN_SHORT, { reason: "own_wallet_short", asset: "XLM" }),
        { status: 200, body: { paymentId: "p7" } },
      ],
    });
    render(<Scanner />);
    await uploadQr();

    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/payer/pay/p7/confirm"));
    expect(quotes(fetchMock)[1]).toEqual({
      merchantId: "m1",
      amountPhp: "100.00",
      chooseAsset: true,
    });
    expect(walletSwitches(fetchMock)).toEqual([]);
  });

  it("falls back to the plain line for a reason it does not know", async () => {
    await refusedWith({ status: 409, body: { error: { details: { reason: "brand_new" } } } });
    expect(screen.getByRole("alert")).toHaveTextContent("Could not start payment. Try again.");
    expect(screen.queryByRole("button", { name: "Use HeyPay wallet" })).toBeNull();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});

describe("Scanner camera", () => {
  let stopTrack: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    stopTrack = vi.fn();
    vi.stubGlobal("isSecureContext", true);
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: async () => ({ getTracks: () => [{ stop: stopTrack }] }) },
    });
    // jsdom plays no video: stand in for a camera feed that always has a frame ready.
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(4);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) =>
      setTimeout(() => cb(0), 0),
    );
  });
  afterEach(() => {
    Reflect.deleteProperty(navigator, "mediaDevices");
  });

  /** The raw code sent in each decode request, in order. */
  function decodes(fetchMock: ReturnType<typeof mockApi>): unknown[] {
    return fetchMock.mock.calls
      .filter(([url]) => url === "/api/qrph/decode")
      .map(([, init]) => (JSON.parse(String(init?.body)) as { raw: unknown }).raw);
  }

  it("turns the camera off when the payer leaves the scan page", async () => {
    jsQR.mockReturnValue(null);
    const { unmount } = render(<Scanner />);
    await userEvent.click(screen.getByRole("button", { name: "Use camera" }));
    await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalled());
    expect(stopTrack).not.toHaveBeenCalled();

    unmount();

    expect(stopTrack).toHaveBeenCalled();
  });

  it("keeps scanning after a code it cannot read, without resending that code", async () => {
    // The camera sees an unreadable code for several frames, then a merchant's.
    for (let i = 0; i < 5; i++) jsQR.mockReturnValueOnce({ data: "NOT-QRPH" });
    const fetchMock = mockApi({
      "/api/qrph/decode": [refused(400, "not a QR Ph code"), DECODED],
      "/api/payments/quote": [{ status: 200, body: { paymentId: "p1" } }],
    });
    render(<Scanner />);
    await userEvent.click(screen.getByRole("button", { name: "Use camera" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/payer/pay/p1/confirm"));
    expect(decodes(fetchMock)).toEqual(["NOT-QRPH", "QRPH-RAW"]);
    // Once the code is read the camera is no longer needed.
    expect(stopTrack).toHaveBeenCalled();
  });
});
