"use client";
import Link from "next/link";
import { Button } from "@/components/ui";
import type { RefusedRequest } from "@/lib/payment-refusal";
import { TurnOnAsset } from "./TurnOnAsset";

const linkClass = "rounded underline";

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
    case "insufficient_balance":
      return `Not enough ${refusal.asset} for this payment. ${still}`;
    case "asset_mismatch":
      return `${refusal.asset} can't be used here. ${still}`;
    default:
      return message;
  }
}

/**
 * A refused payment on the confirm screen: what went wrong, then the one thing
 * the payer can do about it. A failure that is not a known refusal shows its
 * message alone.
 */
export function PaymentRefusalNotice({
  refused,
  currentAsset,
  busy,
  onPayWith,
}: {
  refused: RefusedRequest;
  /** The asset of the payment on screen. */
  currentAsset: string;
  busy?: boolean;
  /** Re-quotes the payment in `asset`. */
  onPayWith: (asset: string) => void;
}) {
  const { refusal } = refused;
  const message = otherAssetMessage(refused, currentAsset);
  // Offered only when it would change something: not for the asset already chosen.
  const payWith = refusal?.payWith && refusal.payWith !== currentAsset ? refusal.payWith : null;
  const short =
    refusal?.reason === "insufficient_balance" || refusal?.reason === "insufficient_fee";
  const topUp = refusal?.reason === "insufficient_fee" ? "XLM" : refusal?.asset;

  return (
    <div className="flex flex-col gap-stack-md">
      <p role="alert" className="text-body-md text-error">
        {message}
      </p>
      {refusal?.reason === "payer_no_trustline" && (
        // Once it is on, the payment is quoted again in that asset.
        <TurnOnAsset asset={refusal.asset} on={false} onTurnedOn={() => onPayWith(refusal.asset)} />
      )}
      {(short || payWith) && (
        <div className="flex flex-wrap items-center gap-stack-md">
          {short && (
            <Link href="/payer/prefund" className={linkClass}>
              Add {topUp}
            </Link>
          )}
          {payWith && (
            <Button
              type="button"
              size="md"
              variant="outline-pill"
              disabled={busy}
              onClick={() => onPayWith(payWith)}
            >
              Pay with {payWith}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
