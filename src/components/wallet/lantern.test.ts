// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const LANTERN = "https://android.golantern.xyz";
const { framing } = vi.hoisted(() => ({
  framing: { parent: "https://android.golantern.xyz" as string | null },
}));
vi.mock("@/lib/lantern", () => ({
  parentOrigin: () => framing.parent,
  lanternOrigins: () => [LANTERN],
}));

import { ACK_TIMEOUT_MS, connectLantern, signWithLantern } from "./lantern";

const TESTNET = "Test SDF Network ; September 2015";
const OWN = "GOWN" + "A".repeat(48) + "WXYZ";
const OTHER = "GOTH" + "B".repeat(48) + "WXYZ";
const EXPECTED = { address: OWN, networkPassphrase: TESTNET, networkName: "Testnet" };

type Message = { type: string } & Record<string, unknown>;

/** What Lantern says back to each request type; the parent window here is the test. */
let answer: (msg: Message) => Message[];
let sent: Message[];

function reply(data: unknown, origin = LANTERN) {
  window.dispatchEvent(new MessageEvent("message", { data, origin, source: window }));
}

beforeEach(() => {
  framing.parent = LANTERN;
  sent = [];
  answer = (msg) => {
    if (msg.type === "lantern:getPublicKey") {
      return [
        { type: "lantern:connecting" },
        { type: "lantern:publicKey", publicKey: OWN, network: "TESTNET" },
      ];
    }
    if (msg.type === "lantern:signXdr") {
      return [
        { type: "lantern:signing", id: msg.id },
        { type: "lantern:xdrSigned", signedXdr: "SIGNED", id: msg.id },
      ];
    }
    return [];
  };
  // In jsdom the page is its own parent, so what HeyPay posts to Lantern lands here.
  vi.spyOn(window, "postMessage").mockImplementation((msg: unknown, target?: unknown) => {
    expect(target).toBe(LANTERN);
    sent.push(msg as Message);
    for (const r of answer(msg as Message)) setTimeout(() => reply(r), 0);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("connectLantern", () => {
  it("returns the account Lantern shares on HeyPay's network", async () => {
    await expect(connectLantern(EXPECTED)).resolves.toEqual({ ok: true, address: OWN });
    expect(sent).toEqual([{ type: "lantern:getPublicKey" }]);
  });

  it("refuses an account on another network", async () => {
    answer = () => [{ type: "lantern:publicKey", publicKey: OWN, network: "PUBLIC" }];
    const result = await connectLantern(EXPECTED);
    expect(result).toMatchObject({ ok: false, reason: "wrong_network" });
    expect(!result.ok && result.message).toMatch(/Switch its network to Testnet/);
  });

  it("says so when the payer turns the request down", async () => {
    answer = () => [{ type: "lantern:connectRejected" }];
    await expect(connectLantern(EXPECTED)).resolves.toMatchObject({ ok: false, reason: "refused" });
  });

  it("asks nothing when HeyPay isn't open inside Lantern", async () => {
    framing.parent = null;
    await expect(connectLantern(EXPECTED)).resolves.toMatchObject({
      ok: false,
      reason: "not_installed",
    });
    expect(sent).toEqual([]);
  });
});

describe("signWithLantern", () => {
  it("hands back what Lantern signed, asked on HeyPay's network with an id", async () => {
    await expect(signWithLantern("UNSIGNED", EXPECTED)).resolves.toEqual({
      ok: true,
      signedXdr: "SIGNED",
    });
    expect(sent[1]).toMatchObject({
      type: "lantern:signXdr",
      xdr: "UNSIGNED",
      networkPassphrase: TESTNET,
    });
    expect(typeof sent[1]?.id).toBe("string");
  });

  it("asks for no signature when Lantern is on another account", async () => {
    answer = () => [{ type: "lantern:publicKey", publicKey: OTHER, network: "TESTNET" }];
    const result = await signWithLantern("UNSIGNED", EXPECTED);
    expect(result).toMatchObject({ ok: false, reason: "wrong_account" });
    expect(!result.ok && result.message).toMatch(/switch to GOWN…WXYZ/);
    expect(sent.map((m) => m.type)).toEqual(["lantern:getPublicKey"]);
  });

  it("says the payer cancelled when they reject the transaction", async () => {
    const connected = answer;
    answer = (msg) =>
      msg.type === "lantern:signXdr"
        ? [
            { type: "lantern:signing", id: msg.id },
            { type: "lantern:signRejected", id: msg.id },
          ]
        : connected(msg);
    await expect(signWithLantern("UNSIGNED", EXPECTED)).resolves.toMatchObject({
      ok: false,
      reason: "cancelled",
    });
  });

  it("passes on why Lantern refused to sign", async () => {
    const connected = answer;
    answer = (msg) =>
      msg.type === "lantern:signXdr"
        ? [{ type: "lantern:txError", error: "Another request is waiting for review.", id: msg.id }]
        : connected(msg);
    const result = await signWithLantern("UNSIGNED", EXPECTED);
    expect(result).toMatchObject({ ok: false, reason: "failed" });
    expect(!result.ok && result.message).toMatch(/Another request is waiting for review/);
  });

  it("reads replies only from Lantern's origin", async () => {
    const connected = answer;
    answer = (msg) => {
      if (msg.type !== "lantern:signXdr") return connected(msg);
      setTimeout(
        () =>
          reply(
            { type: "lantern:xdrSigned", signedXdr: "FORGED", id: msg.id },
            "https://evil.example",
          ),
        0,
      );
      return [
        { type: "lantern:signing", id: msg.id },
        { type: "lantern:xdrSigned", signedXdr: "SIGNED", id: msg.id },
      ];
    };
    await expect(signWithLantern("UNSIGNED", EXPECTED)).resolves.toEqual({
      ok: true,
      signedXdr: "SIGNED",
    });
  });

  it("gives up on a Lantern too old to sign transactions", async () => {
    vi.useFakeTimers();
    const connected = answer;
    answer = (msg) => (msg.type === "lantern:signXdr" ? [] : connected(msg));
    const result = signWithLantern("UNSIGNED", EXPECTED);
    await vi.advanceTimersByTimeAsync(ACK_TIMEOUT_MS);
    const settled = await result;
    expect(settled).toMatchObject({ ok: false, reason: "failed" });
    expect(!settled.ok && settled.message).toMatch(/Update Lantern/);
  });
});
