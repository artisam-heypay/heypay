// The browser's side of the payer's own wallet when HeyPay is open inside
// Lantern (see src/lib/lantern.ts for how that is decided). Lantern injects no
// provider: it frames HeyPay and answers `postMessage` requests from it, a
// protocol documented in Lantern's docs/mini-app-bridge.md:
//
//   HeyPay → Lantern                     Lantern → HeyPay
//   lantern:getPublicKey                 lantern:connecting, then
//                                        lantern:publicKey { publicKey, network } | lantern:connectRejected
//   lantern:signXdr                      lantern:signing at once, then
//     { xdr, networkPassphrase, id }     lantern:xdrSigned { signedXdr }
//                                        | lantern:signRejected { error? } | lantern:txError { error }
//
// `network` is Lantern's id, "TESTNET" or "PUBLIC". `signXdr` signs without
// submitting, as Freighter does, so the signed deposit goes to the server
// exactly as Freighter's would. It needs a connection first, and the
// connection lasts only while HeyPay stays open in Lantern, so every signature
// asks for the account again (no prompt when it is still connected).
//
// Lantern posts its replies to HeyPay's origin, so the check of who sent one is
// ours: only messages from the framing window, at a Lantern origin, are read.
// Replies carry no request id (except signXdr's), so one request runs at a
// time; starting another cancels the one in flight. Nothing here touches a
// key; Lantern keeps it.
import { lanternOrigins, parentOrigin } from "@/lib/lantern";
import {
  shortAddress,
  type FreighterConnection as WalletConnection,
  type FreighterSignature as WalletSignature,
} from "./freighter";

/** How long Lantern has to answer a prompt the payer has to act on. */
export const REQUEST_TIMEOUT_MS = 3 * 60_000;

/** How long Lantern has to acknowledge a `signXdr` before it counts as too old to sign. */
export const ACK_TIMEOUT_MS = 5_000;

/** Lantern's network ids, by the passphrase HeyPay knows each network by. */
const LANTERN_NETWORK: Record<string, string> = {
  "Test SDF Network ; September 2015": "TESTNET",
  "Public Global Stellar Network ; September 2015": "PUBLIC",
};

type Reply = { type?: unknown } & Record<string, unknown>;

/** Why a request to Lantern ended without the answer it asked for. */
class LanternFailure extends Error {
  constructor(
    readonly reason: "not_installed" | "timed_out" | "unsupported",
    message: string,
  ) {
    super(message);
  }
}

let cancelPending: (() => void) | null = null;
let nextId = 0;

/**
 * Post `message` to Lantern and wait for the reply `settle` returns a value
 * for (`undefined` keeps waiting). With `ackType`, a reply of that type must
 * come within ACK_TIMEOUT_MS: Lantern builds before 0.6.0 ignore `signXdr`.
 */
function request<T>(
  message: Record<string, unknown>,
  settle: (reply: Reply) => T | undefined,
  ackType?: string,
): Promise<T> {
  const target = parentOrigin();
  if (typeof window === "undefined" || !target || !lanternOrigins().includes(target)) {
    return Promise.reject(new LanternFailure("not_installed", "HeyPay isn't open inside Lantern."));
  }
  cancelPending?.();

  return new Promise<T>((resolve, reject) => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    function done(finish: () => void) {
      timers.forEach(clearTimeout);
      window.removeEventListener("message", onMessage);
      if (cancelPending === cancel) cancelPending = null;
      finish();
    }
    const cancel = () =>
      done(() =>
        reject(new LanternFailure("timed_out", "Another request to Lantern took its place.")),
      );

    function onMessage(event: MessageEvent) {
      if (event.source !== window.parent || !lanternOrigins().includes(event.origin)) return;
      const reply = event.data as Reply | null;
      if (!reply || typeof reply.type !== "string" || !reply.type.startsWith("lantern:")) return;
      if (reply.type === ackType) {
        clearTimeout(timers[1]);
        return;
      }
      const value = settle(reply);
      if (value !== undefined) done(() => resolve(value));
    }

    cancelPending = cancel;
    window.addEventListener("message", onMessage);
    timers.push(
      setTimeout(
        () => done(() => reject(new LanternFailure("timed_out", "Lantern didn't answer in time."))),
        REQUEST_TIMEOUT_MS,
      ),
    );
    if (ackType) {
      timers.push(
        setTimeout(
          () =>
            done(() =>
              reject(
                new LanternFailure("unsupported", "This version of Lantern can't sign payments."),
              ),
            ),
          ACK_TIMEOUT_MS,
        ),
      );
    }
    window.parent.postMessage(message, target);
  });
}

type Account =
  | { ok: true; address: string; network: string }
  | { ok: false; reason: "refused" | "not_installed" | "failed"; message: string };

/** Ask Lantern for the payer's account; it prompts unless HeyPay is already connected. */
async function account(): Promise<Account> {
  try {
    return await request<Account>({ type: "lantern:getPublicKey" }, (reply) => {
      if (reply.type === "lantern:connectRejected") {
        return { ok: false, reason: "refused", message: "" };
      }
      if (reply.type !== "lantern:publicKey") return undefined;
      return {
        ok: true,
        address: typeof reply.publicKey === "string" ? reply.publicKey : "",
        network: String(reply.network),
      };
    });
  } catch (err) {
    return failure(err);
  }
}

function failure(err: unknown): { ok: false; reason: "not_installed" | "failed"; message: string } {
  if (err instanceof LanternFailure && err.reason === "not_installed") {
    return {
      ok: false,
      reason: "not_installed",
      message:
        "Lantern signs only while HeyPay is open inside it. Open HeyPay from Lantern's Apps tab.",
    };
  }
  if (err instanceof LanternFailure && err.reason === "unsupported") {
    return {
      ok: false,
      reason: "failed",
      message:
        "This version of Lantern can't sign payments, so nothing was sent. " +
        "Update Lantern, then try again.",
    };
  }
  return { ok: false, reason: "failed", message: "Lantern didn't answer. Try again." };
}

/**
 * Asks Lantern for the payer's account. Refuses, with the reason, when HeyPay
 * isn't open inside Lantern, when the payer turns the request down, and when
 * Lantern is on another network than HeyPay.
 */
export async function connectLantern(expected: {
  networkPassphrase: string;
  networkName: string;
}): Promise<WalletConnection> {
  const found = await account();
  if (!found.ok) {
    if (found.reason === "not_installed") return { ...found, reason: found.reason };
    return {
      ok: false,
      reason: "refused",
      message:
        found.reason === "refused"
          ? "Lantern did not share an account. Approve the request in Lantern to connect."
          : found.message,
    };
  }
  if (found.network !== LANTERN_NETWORK[expected.networkPassphrase]) {
    return {
      ok: false,
      reason: "wrong_network",
      message:
        `Lantern is not on ${expected.networkName}. ` +
        `Switch its network to ${expected.networkName}, then connect again.`,
    };
  }
  return { ok: true, address: found.address };
}

/**
 * Asks Lantern to sign a transaction with the payer's connected account. The
 * key stays in Lantern, which reviews the transaction with the payer first:
 * what comes back is the transaction with the signature on it. Refuses first
 * when Lantern is on another network or account than the transaction needs.
 * Whatever the answer, nothing is sent here.
 */
export async function signWithLantern(
  xdr: string,
  expected: { address: string; networkPassphrase: string; networkName: string },
): Promise<WalletSignature> {
  const found = await account();
  if (!found.ok) {
    if (found.reason === "refused") {
      return { ok: false, reason: "cancelled", message: "You cancelled — nothing was sent." };
    }
    return { ...found, reason: found.reason };
  }
  if (found.network !== LANTERN_NETWORK[expected.networkPassphrase]) {
    return {
      ok: false,
      reason: "wrong_network",
      message:
        `Lantern is on another network, so nothing was sent. ` +
        `In Lantern, switch the network to ${expected.networkName}, then try again.`,
    };
  }
  if (found.address !== expected.address) {
    return {
      ok: false,
      reason: "wrong_account",
      message:
        `Lantern is on another account, so nothing was sent. ` +
        `In Lantern, switch to ${shortAddress(expected.address)}, the wallet you connected, ` +
        "then try again.",
    };
  }

  const id = `heypay-${++nextId}`;
  try {
    return await request<WalletSignature>(
      { type: "lantern:signXdr", xdr, networkPassphrase: expected.networkPassphrase, id },
      (reply) => {
        if (reply.id !== undefined && reply.id !== id) return undefined;
        if (reply.type === "lantern:xdrSigned" && typeof reply.signedXdr === "string") {
          return { ok: true, signedXdr: reply.signedXdr };
        }
        if (reply.type === "lantern:signRejected" && typeof reply.error !== "string") {
          return { ok: false, reason: "cancelled", message: "You cancelled — nothing was sent." };
        }
        if (reply.type === "lantern:signRejected" || reply.type === "lantern:txError") {
          const said =
            typeof reply.error === "string" && reply.error ? ` Lantern said: ${reply.error}` : "";
          return {
            ok: false,
            reason: "failed",
            message: `Lantern did not sign, so nothing was sent.${said}`,
          };
        }
        return undefined;
      },
      "lantern:signing",
    );
  } catch (err) {
    return failure(err);
  }
}
