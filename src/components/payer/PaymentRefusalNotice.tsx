"use client";
import { useState } from "react";
import Link from "next/link";
import { Button, Notice } from "@/components/ui";
import type { PaymentAsset } from "@/lib/assets";
import { isOwnWalletRefusal, lockedXlmNote, type RefusedRequest } from "@/lib/payment-refusal";
import { TurnOnAsset } from "./TurnOnAsset";

const linkClass =
  "inline-flex min-h-11 items-center rounded-full border-2 border-primary px-stack-md py-2 " +
  "font-display text-body-md font-bold text-primary-ink hover:bg-primary/5";

/**
 * What the payer reads when they tapped another asset and it was turned down.
 * The payment on screen is still in `currentAsset`, so the server's message,
 * which may offer that very asset ("pay with USDC"), would read as nonsense.
 */
function otherAssetMessage(refused: RefusedRequest, currentAsset: string): string {
  const { refusal, message } = refused;
  if (!refusal || refusal.asset === currentAsset) return message;
  const still = `You're still paying with ${currentAsset}.`;
  switch (refusal.reason) {
    case "insufficient_balance": {
      const add = refusal.addXlm ? ` Add about ${refusal.addXlm} XLM.` : "";
      return `Not enough ${refusal.asset} for this payment.${add}${lockedXlmNote(refusal)} ${still}`;
    }
    case "asset_mismatch":
      return `${refusal.asset} can't be used here. ${still}`;
    default:
      return message;
  }
}

/**
 * A refused payment on the confirm screen: what went wrong, then what the payer
 * can do about it. A failure that is not a known refusal shows its message alone.
 */
export function PaymentRefusalNotice({
  refused,
  currentAsset,
  busy,
  onPayWith,
  onRetry,
  onUseHeypayWallet,
}: {
  refused: RefusedRequest;
  /** The asset of the payment on screen. */
  currentAsset: string;
  busy?: boolean;
  /** Re-quotes the payment in `asset`. */
  onPayWith: (asset: string) => void;
  /** Quotes the same payment again, once the payer has fixed their own wallet. */
  onRetry?: () => void;
  /** Quotes the payment again once the HeyPay wallet pays, in the `asset` it can pay. */
  onUseHeypayWallet?: (asset: PaymentAsset) => void;
}) {
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<{
    forRefused: RefusedRequest;
    message: string;
  } | null>(null);
  const { refusal } = refused;
  const message = otherAssetMessage(refused, currentAsset);
  // Offered only when it would change something: not for the asset already chosen.
  const payWith = refusal?.payWith && refusal.payWith !== currentAsset ? refusal.payWith : null;
  const short =
    refusal?.reason === "insufficient_balance" || refusal?.reason === "insufficient_fee";
  const topUp = refusal?.reason === "insufficient_fee" ? "XLM" : refusal?.asset;
  // The payer's own wallet is what cannot pay, so topping up or turning on an
  // asset in the HeyPay wallet would not help. Switching to it might.
  const own = isOwnWalletRefusal(refusal);
  const heypayAsset = own ? refusal?.heypayAsset : undefined;
  const disabled = busy || switching;
  const activeSwitchError = switchError?.forRefused === refused ? switchError.message : null;

  async function useHeypayWallet(asset: PaymentAsset) {
    if (switching) return;
    setSwitching(true);
    setSwitchError(null);
    try {
      const res = await fetch("/api/wallet/external", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ walletMode: "CUSTODIAL" }),
      });
      if (!res.ok) {
        setSwitchError({
          forRefused: refused,
          message: "Could not switch to your HeyPay wallet. Try again.",
        });
        return;
      }
      onUseHeypayWallet?.(asset);
    } catch {
      setSwitchError({
        forRefused: refused,
        message: "Could not switch to your HeyPay wallet. Try again.",
      });
    } finally {
      setSwitching(false);
    }
  }

  return (
    <div className="flex flex-col gap-stack-md">
      <Notice tone="error">{message}</Notice>
      {refusal?.reason === "payer_no_trustline" && (
        // Once it is on, the payment is quoted again in that asset.
        <TurnOnAsset asset={refusal.asset} on={false} onTurnedOn={() => onPayWith(refusal.asset)} />
      )}
      {(short || payWith || own) && (
        <div className="flex flex-wrap items-center gap-stack-md">
          {short && (
            <Link
              href={topUp ? `/payer/prefund?asset=${encodeURIComponent(topUp)}` : "/payer/prefund"}
              className={linkClass}
            >
              Add {topUp}
            </Link>
          )}
          {heypayAsset && onUseHeypayWallet && (
            <Button
              type="button"
              size="md"
              variant="outline-pill"
              disabled={disabled}
              onClick={() => void useHeypayWallet(heypayAsset)}
            >
              Use HeyPay wallet
            </Button>
          )}
          {own && onRetry && (
            <Button
              type="button"
              size="md"
              variant="outline-pill"
              disabled={disabled}
              onClick={onRetry}
            >
              Try again
            </Button>
          )}
          {payWith && (
            <Button
              type="button"
              size="md"
              variant="outline-pill"
              disabled={disabled}
              onClick={() => onPayWith(payWith)}
            >
              Pay with {payWith}
            </Button>
          )}
          {own && !heypayAsset && (
            <Link href="/payer/settings" className={linkClass}>
              Wallet settings
            </Link>
          )}
        </div>
      )}
      {activeSwitchError && (
        <p aria-live="polite" className="text-body-sm text-error">
          {activeSwitchError}
        </p>
      )}
    </div>
  );
}
