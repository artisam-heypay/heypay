// src/lib/payment-refusal.ts
//
// The reasons a payment is refused before any money moves that the payer can do
// something about, and what the payer reads for each. The reason travels in the
// error's `details`, so a screen can offer the next step (a button or a link)
// next to the message.
import { ALL_ASSETS, type PaymentAsset } from "@/lib/assets";
import { dec } from "@/lib/money";

export type PaymentRefusalReason =
  /** The payer's wallet has no trustline for the asset yet. */
  | "payer_no_trustline"
  /** The asset the payer has, or what would take it, is not the asset HeyPay accepts. */
  | "asset_mismatch"
  /** The wallet holds less of the asset than the payment needs. */
  | "insufficient_balance"
  /** The wallet holds too little XLM for the network fees. */
  | "insufficient_fee"
  /** The payer's own wallet holds less of the asset than the payment needs. */
  | "own_wallet_short"
  /** The payer's own wallet holds too little XLM for the network fees. */
  | "own_wallet_short_fee"
  /** The payer's own wallet cannot hold the asset: no account, or no trustline. */
  | "own_wallet_cannot_hold";

const REASONS: readonly PaymentRefusalReason[] = [
  "payer_no_trustline",
  "asset_mismatch",
  "insufficient_balance",
  "insufficient_fee",
  "own_wallet_short",
  "own_wallet_short_fee",
  "own_wallet_cannot_hold",
];

const OWN_WALLET_REASONS: readonly PaymentRefusalReason[] = [
  "own_wallet_short",
  "own_wallet_short_fee",
  "own_wallet_cannot_hold",
];

/**
 * Where an `asset_mismatch` was found. A payer whose own asset is the wrong one
 * is told so; the other two are HeyPay's side and read the same.
 */
export type AssetMismatchCause =
  /** The escrow instance set for the asset holds a different token. */
  | "escrow"
  /** The payer's wallet holds the same code from another issuer. */
  | "payer_issuer"
  /** The treasury cannot receive the asset. */
  | "destination";

export type PaymentRefusal = {
  reason: PaymentRefusalReason;
  /** The asset the payment was to be made in. */
  asset: PaymentAsset;
  /** Where the mismatch is, for `asset_mismatch`. */
  cause?: AssetMismatchCause;
  /** Another asset the payer could use for this payment, when there is one. */
  payWith?: PaymentAsset;
  /** Roughly how much XLM the network fees need, for `insufficient_fee`. */
  feeXlm?: string;
  /** Roughly how much more XLM the payment needs, for `insufficient_balance` in XLM. */
  addXlm?: string;
  /** The part of the wallet's XLM the network lets nothing spend, when XLM is short. */
  lockedXlm?: string;
  /** For an own-wallet refusal: an asset the payer's HeyPay wallet could pay this in. */
  heypayAsset?: PaymentAsset;
};

/** Whether the payer's own wallet, not their HeyPay wallet, is what cannot pay. */
export function isOwnWalletRefusal(refusal: PaymentRefusal | null | undefined): boolean {
  return OWN_WALLET_REASONS.some((r) => r === refusal?.reason);
}

/**
 * Why a wallet that shows enough XLM is still short, or "" when nothing is
 * locked. The balance on screen includes the locked part.
 */
export function lockedXlmNote({ lockedXlm }: PaymentRefusal): string {
  if (!lockedXlm) return "";
  return ` ${dec(lockedXlm).toString()} XLM stays in your wallet as the network's minimum balance.`;
}

/** What the payer reads: what is wrong, then what to do about it. */
export function refusalMessage(refusal: PaymentRefusal): string {
  const { reason, asset, cause, payWith, feeXlm, addXlm } = refusal;
  switch (reason) {
    case "payer_no_trustline":
      return `Turn on ${asset} first.`;
    case "asset_mismatch":
      // The payer can see this asset in their wallet, so say why it is not taken.
      if (cause === "payer_issuer") {
        const why = `Your ${asset} is from a different issuer than the one HeyPay accepts, so it can't be used here.`;
        return payWith ? `${why} Pay with ${payWith} instead.` : why;
      }
      return payWith
        ? `This shop is paid in a different currency. Pay with ${payWith} instead.`
        : "This shop is paid in a different currency.";
    case "insufficient_balance": {
      const add = addXlm ? `add about ${addXlm} XLM` : "add more";
      const orPayWith = payWith ? ` or pay with ${payWith}` : "";
      return `Not enough ${asset} — ${add}${orPayWith}.${lockedXlmNote(refusal)}`;
    }
    case "insufficient_fee":
      return feeXlm
        ? `Not enough XLM for the network fee — add about ${feeXlm} XLM.${lockedXlmNote(refusal)}`
        : "Not enough XLM for the network fee — add more XLM.";
    case "own_wallet_short":
      return `Your wallet does not have enough ${asset} for this payment. Add ${asset} to it, then try again.`;
    case "own_wallet_short_fee":
      return "Your wallet needs more XLM for network fees. Add XLM to it, then try again.";
    case "own_wallet_cannot_hold":
      return `Your wallet cannot hold ${asset} yet. Add ${asset} to it, then try again.`;
  }
}

/** A failed request as a screen shows it: the message, and the refusal when it is one. */
export type RefusedRequest = { message: string; refusal: PaymentRefusal | null };

/**
 * Reads an API error body. `refusal` is set only when the body names one of the
 * reasons above; any other error keeps its message, or gets `fallback`.
 */
export function readRefusal(body: unknown, fallback: string): RefusedRequest {
  const error = (body as { error?: { message?: unknown; details?: unknown } } | null)?.error;
  const message = typeof error?.message === "string" ? error.message : fallback;
  const details = error?.details as Partial<PaymentRefusal> | null | undefined;
  const reason = REASONS.find((r) => r === details?.reason);
  if (!reason || typeof details?.asset !== "string") return { message, refusal: null };
  const heypayAsset = ALL_ASSETS.find((a) => a === details.heypayAsset);
  return {
    message,
    refusal: {
      reason,
      asset: details.asset,
      payWith: details.payWith,
      feeXlm: details.feeXlm,
      addXlm: details.addXlm,
      lockedXlm: details.lockedXlm,
      ...(heypayAsset && { heypayAsset }),
    },
  };
}

/**
 * Set on a request made for the wrong wallet: the payer changed which wallet
 * pays after the confirm screen was drawn. Names the wallet that pays now.
 */
export type PayingWalletChange = "heypay_wallet_pays" | "own_wallet_pays";

/** Reads an API error body for a `PayingWalletChange`, or null when it carries none. */
export function payingWalletChange(body: unknown): PayingWalletChange | null {
  const reason = (body as { error?: { details?: { reason?: unknown } } } | null)?.error?.details
    ?.reason;
  return reason === "heypay_wallet_pays" || reason === "own_wallet_pays" ? reason : null;
}
