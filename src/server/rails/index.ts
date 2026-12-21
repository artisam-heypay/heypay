// src/server/rails/index.ts
import "server-only";
import type { PaymentRailProvider } from "@/server/rails/provider";
import { mockProvider } from "@/server/rails/mock";
import { assertPaymongoConfig, paymongoProvider } from "@/server/rails/paymongo";
import { xenditProvider } from "@/server/rails/xendit";
import { isMainnet } from "@/server/stellar/horizon";

// Values pasted into deploy dashboards can arrive wrapped in quotes or with stray
// whitespace; a strict match would silently fall back to mock, so normalize first.
function normalizeRailName(name?: string): string {
  return (name ?? "")
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .toLowerCase();
}

type RailName = "xendit" | "paymongo" | "mock";

/** The rail a PAYMENT_RAIL value names, or null when it is unset or unknown. */
function railName(name?: string): RailName | null {
  const normalized = normalizeRailName(name);
  return normalized === "xendit" || normalized === "paymongo" || normalized === "mock"
    ? normalized
    : null;
}

/**
 * `next build` evaluates server modules to collect page data, usually without
 * the runtime's secrets. Configuration is checked when the app starts, not then.
 */
const isBuildPhase = () => process.env.NEXT_PHASE === "phase-production-build";

/** Stands in for the rail during `next build` on a deploy the app itself would refuse to start. */
function refusingProvider(reason: string): PaymentRailProvider {
  const refuse = () => Promise.reject(new Error(reason));
  return {
    supportsAsset: () => false,
    getDepositAddress: refuse,
    getQuote: refuse,
    createPayout: refuse,
    getPayoutStatus: refuse,
    cancelPayout: refuse,
  };
}

/**
 * The settlement rail for a PAYMENT_RAIL value. Off mainnet, anything unset or
 * unknown is the mock. On Stellar mainnet PayMongo is the sole payout rail
 * (Month 2 SOW, issue #276): xendit, mock, unset and unknown values are all
 * refused, since any of them would take payers' real crypto and pay merchants
 * through a rail HeyPay does not run on mainnet, or not at all. PayMongo's key
 * and source account are checked here, at startup, rather than at the first
 * payout after a payer's crypto has already moved.
 */
export function selectRail(name?: string): PaymentRailProvider {
  const selected = railName(name);
  const build = isBuildPhase();
  if (isMainnet() && selected !== "paymongo") {
    const reason =
      `PAYMENT_RAIL=${JSON.stringify(name ?? null)} cannot settle payments on Stellar mainnet; ` +
      "PayMongo is the only mainnet payout rail, so set it to paymongo";
    if (build) return refusingProvider(reason);
    throw new Error(reason);
  }
  switch (selected) {
    case "xendit":
      return xenditProvider;
    case "paymongo":
      if (!build) assertPaymongoConfig();
      return paymongoProvider;
    default:
      return mockProvider;
  }
}

export const rail: PaymentRailProvider = selectRail(process.env.PAYMENT_RAIL);

/**
 * Whether a payout counts as settled as soon as Xendit accepts it, instead of
 * after the minutes Xendit's test simulator takes to report SUCCEEDED. Only on
 * a Xendit test key off mainnet, where no real money moves and every valid
 * payout succeeds. Never on mainnet and never on PayMongo, whose accepted
 * transfer is only `pending`. PAYOUT_FAST_SETTLE=false turns it off.
 */
export function fastSettleEnabled(): boolean {
  if (isMainnet()) return false;
  if (normalizeRailName(process.env.PAYOUT_FAST_SETTLE) === "false") return false;
  if (railName(process.env.PAYMENT_RAIL) !== "xendit") return false;
  return (process.env.XENDIT_SECRET_KEY ?? "").trim().startsWith("xnd_development_");
}

console.log(
  `[rails] PAYMENT_RAIL=${JSON.stringify(process.env.PAYMENT_RAIL ?? null)} -> ` +
    `${railName(process.env.PAYMENT_RAIL) ?? "mock"}, fast settle ${fastSettleEnabled() ? "on" : "off"}`,
);

export type { PaymentRailProvider } from "@/server/rails/provider";
