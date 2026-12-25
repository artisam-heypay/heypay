// The payer's own wallet, whichever one it is here. Inside Lantern's Apps tab
// it is Lantern, which signs over the frame's postMessage bridge; anywhere else
// it is Freighter, through the wallets kit. Both answer the same way, so the
// screens that connect a wallet or ask for a signature don't need to know which.
import { isInLantern } from "@/lib/lantern";
import {
  connectFreighter,
  signWithFreighter,
  type FreighterConnection,
  type FreighterSignature,
} from "./freighter";
import { connectLantern, signWithLantern } from "./lantern";

export type OwnWalletConnection = FreighterConnection;
export type OwnWalletSignature = FreighterSignature;

/** Connects the wallet the payer has here: Lantern inside Lantern, otherwise Freighter. */
export function connectOwnWallet(expected: {
  networkPassphrase: string;
  networkName: string;
}): Promise<OwnWalletConnection> {
  return isInLantern() ? connectLantern(expected) : connectFreighter(expected);
}

/** Asks the wallet the payer has here to sign `xdr`. Nothing is sent. */
export function signWithOwnWallet(
  xdr: string,
  expected: { address: string; networkPassphrase: string; networkName: string },
): Promise<OwnWalletSignature> {
  return isInLantern() ? signWithLantern(xdr, expected) : signWithFreighter(xdr, expected);
}
