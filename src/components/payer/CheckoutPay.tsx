"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui";
import { readRefusal, type RefusedRequest } from "@/lib/payment-refusal";
import { PaymentRefusalNotice } from "./PaymentRefusalNotice";
import { PayWithChoice, type PayChoice } from "./PayWithChoice";

/**
 * Starts the payment of a store's checkout. The store set the amount, so all the
 * payer picks here is the coin, when their wallet can pay in more than one.
 */
export function CheckoutPay({
  checkoutId,
  merchantName,
  amountPhp,
}: {
  checkoutId: string;
  merchantName: string;
  amountPhp: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [options, setOptions] = useState<PayChoice[] | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [refused, setRefused] = useState<{ asset: string; failure: RefusedRequest } | null>(null);

  async function start(asset?: string) {
    setBusy(true);
    setPending(asset ?? null);
    setRefused(null);
    const settle = () => {
      setBusy(false);
      setPending(null);
    };
    const refuse = (failure: RefusedRequest) => {
      setRefused({ asset: asset ?? "XLM", failure });
      setOptions(null);
      settle();
    };
    try {
      const res = await fetch("/api/payments/quote", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ checkoutId, ...(asset ? { asset } : { chooseAsset: true }) }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        refuse(readRefusal(data, "Could not start payment. Try again."));
      } else if (data?.choose) {
        setOptions(data.choose as PayChoice[]);
        settle();
      } else {
        // Still busy until the confirm screen takes over: a second tap would start
        // a second payment.
        router.push(`/payer/pay/${(data as { paymentId: string }).paymentId}/confirm`);
      }
    } catch {
      refuse({ message: "Network error. Try again.", refusal: null });
    }
  }

  if (options) {
    return (
      <PayWithChoice
        amountPhp={amountPhp}
        merchantName={merchantName}
        options={options}
        pending={pending}
        backLabel="Back to the order"
        onPick={(asset) => void start(asset)}
        onBack={() => setOptions(null)}
      />
    );
  }

  return (
    <div className="flex flex-col gap-stack-md">
      {refused && (
        <PaymentRefusalNotice
          refused={refused.failure}
          currentAsset={refused.asset}
          busy={busy}
          onPayWith={(asset) => void start(asset)}
          onUseHeypayWallet={() => void start()}
        />
      )}
      <Button type="button" loading={busy} onClick={() => void start()}>
        {busy ? "Getting the price…" : refused ? "Try again" : "Continue to pay"}
      </Button>
    </div>
  );
}
