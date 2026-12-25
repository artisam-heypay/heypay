import "server-only";
import { Horizon, Networks } from "@stellar/stellar-sdk";

let server: Horizon.Server | null = null;

export function getHorizon(): Horizon.Server {
  if (!server) {
    const url = process.env.STELLAR_HORIZON_URL?.trim();
    if (!url) throw new Error("STELLAR_HORIZON_URL is not set");
    if (isMainnet()) {
      if (!url.startsWith("https://")) {
        throw new Error("STELLAR_HORIZON_URL must use https:// on Stellar mainnet");
      }
      let host = "";
      try {
        host = new URL(url).hostname.toLowerCase();
      } catch {
        throw new Error("STELLAR_HORIZON_URL is not a valid URL");
      }
      if (host.includes("testnet") || host.includes("futurenet")) {
        throw new Error(
          `STELLAR_HORIZON_URL (${host}) points to a test network on Stellar mainnet`,
        );
      }
    }
    server = new Horizon.Server(url, { allowHttp: url.startsWith("http://") });
  }
  return server;
}

export function getNetworkPassphrase(): string {
  const network = process.env.STELLAR_NETWORK?.trim().toLowerCase();
  const explicit = process.env.STELLAR_NETWORK_PASSPHRASE?.trim();
  if (network === "mainnet" && explicit && explicit !== Networks.PUBLIC) {
    throw new Error(
      "STELLAR_NETWORK=mainnet conflicts with STELLAR_NETWORK_PASSPHRASE (must be Stellar Public Network)",
    );
  }
  if (network === "testnet" && explicit === Networks.PUBLIC) {
    throw new Error(
      "STELLAR_NETWORK=testnet conflicts with STELLAR_NETWORK_PASSPHRASE (public network passphrase)",
    );
  }
  if (explicit) return explicit;
  return network === "mainnet" ? Networks.PUBLIC : Networks.TESTNET;
}

/** True when the app runs against the Stellar public network (real money). */
export function isMainnet(): boolean {
  return getNetworkPassphrase() === Networks.PUBLIC;
}

export function __resetHorizonForTests(): void {
  server = null;
}
