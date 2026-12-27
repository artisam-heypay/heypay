"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { dec, displayAsset, displayPhp } from "@/lib/money";
import { payingWalletChange, readRefusal, type RefusedRequest } from "@/lib/payment-refusal";
import { EscrowCallBuildError } from "@/lib/client/escrow-call";
import { buildEscrowDeposit, type EscrowDepositInstructions } from "@/lib/client/escrow-deposit";
import { signWithOwnWallet } from "@/components/wallet/own-wallet";
import { useOwnWalletName, type OwnWalletName } from "@/components/wallet/OwnWalletName";
import { Button, Icon } from "@/components/ui";
import { AssetPicker } from "./AssetPicker";
import { ConversionBreakdown } from "./ConversionBreakdown";
import { PaymentRefusalNotice } from "./PaymentRefusalNotice";
import { WalletSourceRow } from "./WalletSourceRow";
import { usePaymentTracker } from "./PaymentTracker";
import type { PaymentStatus } from "@/generated/prisma/client";

export type ConfirmAssetOption = { asset: string; available: string; canReceive: boolean };

/** The payer's own wallet, when it pays instead of the HeyPay one. */
export type ConfirmOwnWallet = {
  /** The account they connected; the escrow deposit comes from it. */
  address: string;
  /** The network HeyPay runs on; the wallet must be on the same one. */
  networkPassphrase: string;
  networkName: string;
};

/** Where a payment signed in the payer's own wallet has got to. */
type SigningStep = "preparing" | "signing" | "resigning" | "sending";

function signingStepNote(step: SigningStep, wallet: OwnWalletName): string {
  return {
    preparing: "Preparing the payment…",
    signing: `Approve the payment in ${wallet}…`,
    resigning:
      "That approval came after the transaction expired, so nothing was sent. " +
      `Approve the new one in ${wallet}…`,
    sending: "Sending the signed payment…",
  }[step];
}

// A deposit is valid for two minutes at most. One approved after that is asked
// for once more, on a fresh deposit, before the payer is told to start again.
const SIGN_ATTEMPTS = 2;

/** Why the server did not take a signed deposit, when it says so. */
function signedRefusalReason(body: unknown): string | null {
  const reason = (body as { error?: { details?: { reason?: unknown } } } | null)?.error?.details
    ?.reason;
  return typeof reason === "string" ? reason : null;
}

/** Why the escrow deposit could not be built in the browser, as the payer reads it. */
function buildFailure(err: unknown): string {
  if (err instanceof EscrowCallBuildError) {
    if (err.reason === "account_not_found") {
      return "Your wallet's account was not found on the network. Fund it, then try again.";
    }
    if (err.reason === "simulation_failed") {
      return "The network would not run this payment from your wallet. Check its balance, then try again.";
    }
    return "This payment needs a signature your wallet cannot give.";
  }
  return "Could not prepare the payment. Try again.";
}

export function ConfirmPayment(props: {
  paymentId: string;
  merchantId: string | null;
  /** The store's checkout this pays: a new quote has to pay the same one. */
  checkoutId?: string | null;
  asset: string;
  assetOptions: ConfirmAssetOption[];
  amountPhp: string;
  quotedRate: string;
  amountAsset: string;
  networkFeeXlm: string;
  /** Upper estimate of the escrow deposit's Soroban fee; null when not escrowed. */
  escrowFeeXlm?: string | null;
  quoteExpiresAt: string | null;
  merchantName: string;
  walletPublicKey: string;
  availableAsset: string;
  approxPhp: string;
  /**
   * Set when the payer pays from their own wallet: the balances above are that
   * account's, and the payment is signed in that wallet instead of confirmed
   * with the HeyPay wallet.
   */
  ownWallet?: ConfirmOwnWallet | null;
}) {
  const router = useRouter();
  const tracker = usePaymentTracker();
  const walletName = useOwnWalletName();
  const amountPhp = dec(props.amountPhp);
  const amountAsset = dec(props.amountAsset);
  const networkFeeXlm = dec(props.networkFeeXlm);
  const availableAsset = dec(props.availableAsset);
  // A Stellar fee is always paid in XLM. When XLM funds the payment it comes out
  // of the same balance as the amount; otherwise it is a separate XLM debit.
  const isXlm = props.asset === "XLM";
  const escrowFeeXlm = props.escrowFeeXlm ? dec(props.escrowFeeXlm) : null;
  const requiredAsset = isXlm
    ? amountAsset.plus(networkFeeXlm).plus(escrowFeeXlm ?? 0)
    : amountAsset;
  // The button names what leaves the wallet, as "Most taken from your wallet"
  // does. Only an XLM payment's escrow fee is a most, not an exact amount.
  const payLabel = `Pay ${isXlm && escrowFeeXlm ? "up to " : ""}${displayAsset(requiredAsset, props.asset)}`;

  const [processing, setProcessing] = useState(false);
  const [switching, setSwitching] = useState(false);
  // The last quote or confirmation the server turned down, and why.
  const [refused, setRefused] = useState<RefusedRequest | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [signingStep, setSigningStep] = useState<SigningStep | null>(null);

  const expired = secondsLeft !== null && secondsLeft <= 0;
  const insufficient = availableAsset.lessThan(requiredAsset);

  useEffect(() => {
    if (!props.quoteExpiresAt) return;
    const target = new Date(props.quoteExpiresAt).getTime();
    const tick = () => setSecondsLeft(Math.max(0, Math.floor((target - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [props.quoteExpiresAt]);

  const onPage = useRef(true);
  useEffect(() => {
    onPage.current = true;
    return () => {
      onPage.current = false;
    };
  }, []);

  /**
   * A quote locks one asset's rate, so picking a different asset means cancelling
   * this payment and quoting a fresh one rather than mutating it in place. The
   * same goes for trying again in the same asset once a refusal has been fixed.
   */
  async function switchAsset(asset: string) {
    if (switching) return;
    setSwitching(true);
    setRefused(null);
    try {
      const res = await fetch("/api/payments/quote", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(props.checkoutId
            ? { checkoutId: props.checkoutId }
            : { merchantId: props.merchantId, amountPhp: props.amountPhp }),
          asset,
        }),
      });
      if (!res.ok) {
        setRefused(readRefusal(await res.json().catch(() => null), `Could not quote in ${asset}.`));
        return;
      }
      const { paymentId } = (await res.json()) as { paymentId: string };
      // Release the superseded quote's reservation; the new one already holds funds.
      await fetch(`/api/payments/${props.paymentId}/cancel`, {
        method: "POST",
        headers: { "content-type": "application/json" },
      }).catch(() => {});
      router.replace(`/payer/pay/${paymentId}/confirm`);
    } catch {
      setRefused({ message: "Network error.", refusal: null });
    } finally {
      setSwitching(false);
    }
  }

  // The tracker owns the progress overlay from here on, so it keeps following
  // the payment after the payer leaves this page.
  async function confirm() {
    setProcessing(true);
    tracker.show({
      paymentId: props.paymentId,
      merchantName: props.merchantName,
      amountPhpDisplay: displayPhp(amountPhp),
    });
    try {
      const res = await fetch(`/api/payments/${props.paymentId}/confirm`, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: "{}",
      });
      if (!res.ok) {
        const body: unknown = await res.json().catch(() => null);
        const failed = readRefusal(body, "Could not authorize the payment.");
        // The payer turned on their own wallet after this page was drawn. The
        // HeyPay wallet paid nothing; draw the page again for the wallet that pays.
        const ownWalletPays = payingWalletChange(body) === "own_wallet_pays";
        // A refusal held nothing, so the payer can fix it here and try again. The
        // overlay would cover the button that does. A payer who minimized it is on
        // another page by now, where only the overlay can tell them.
        if (onPage.current && (failed.refusal || ownWalletPays)) {
          tracker.hide();
          setRefused(failed);
          setProcessing(false);
          if (ownWalletPays) router.refresh();
          return;
        }
        tracker.fail(failed.message);
        return;
      }
      const { status } = (await res.json()) as { status: PaymentStatus };
      tracker.follow(status);
    } catch {
      tracker.fail("Network error.");
    }
  }

  /**
   * Pays from the payer's own wallet. The server says what the escrow deposit
   * must be, this browser builds it, the payer's wallet signs it, and the server
   * checks the signed transaction against the payment before it is sent. HeyPay signs
   * nothing. Until the server has taken it, nothing was sent, so every failure
   * on the way leaves the payment as it was and the payer can try again.
   */
  async function signAndPay() {
    const own = props.ownWallet;
    if (!own) return;
    const stop = (failed: RefusedRequest) => {
      setRefused(failed);
      setSigningStep(null);
      setProcessing(false);
    };
    // The payer switched back to their HeyPay wallet (or own wallets were turned
    // off) after this page was drawn. Nothing was signed for it or sent; draw
    // the page again for the HeyPay wallet, which they confirm with as usual.
    const backToHeyPayWallet = () => {
      stop({
        message:
          "You switched back to your HeyPay wallet, so nothing was sent from your own wallet. " +
          "Check the wallet below, then confirm.",
        refusal: null,
      });
      router.refresh();
    };
    const wrongWallet = (res: Response, body: unknown) =>
      res.status === 404 || payingWalletChange(body) === "heypay_wallet_pays";

    setProcessing(true);
    setRefused(null);
    try {
      const json = { "content-type": "application/json" };
      for (let attempt = 1; ; attempt++) {
        setSigningStep(attempt === 1 ? "preparing" : "resigning");
        const prepared = await fetch(`/api/payments/${props.paymentId}/prepare`, {
          method: "POST",
          headers: json,
          body: "{}",
        });
        if (!prepared.ok) {
          const body: unknown = await prepared.json().catch(() => null);
          if (wrongWallet(prepared, body)) return backToHeyPayWallet();
          // Paid or cancelled in another tab: the page then says so instead.
          if (prepared.status === 409) router.refresh();
          return stop(readRefusal(body, "Could not prepare the payment."));
        }
        const instructions = (await prepared.json()) as EscrowDepositInstructions;

        let deposit: { xdr: string };
        try {
          deposit = await buildEscrowDeposit(instructions);
        } catch (err) {
          return stop({ message: buildFailure(err), refusal: null });
        }

        if (attempt === 1) setSigningStep("signing");
        const signature = await signWithOwnWallet(deposit.xdr, own);
        if (!signature.ok) return stop({ message: signature.message, refusal: null });

        // Approved after the deposit stopped being valid: the network would turn
        // it down, so it is not sent.
        const late = Date.now() >= Date.parse(instructions.validUntil);
        if (!late) {
          setSigningStep("sending");
          const res = await fetch(`/api/payments/${props.paymentId}/signed`, {
            method: "POST",
            headers: json,
            body: JSON.stringify({ xdr: signature.signedXdr }),
          });
          if (res.ok) {
            const { status } = (await res.json()) as { status: PaymentStatus };
            setSigningStep(null);
            tracker.show({
              paymentId: props.paymentId,
              merchantName: props.merchantName,
              amountPhpDisplay: displayPhp(amountPhp),
            });
            tracker.follow(status);
            return;
          }
          const body: unknown = await res.json().catch(() => null);
          if (wrongWallet(res, body)) return backToHeyPayWallet();
          if (signedRefusalReason(body) !== "expired") {
            if (res.status === 409) router.refresh();
            return stop(readRefusal(body, "Could not send the payment."));
          }
        }
        if (attempt === SIGN_ATTEMPTS) {
          return stop({
            message:
              "The transaction expired before it was approved, so nothing was sent. Try again.",
            refusal: null,
          });
        }
      }
    } catch {
      stop({ message: "Network error. Nothing was sent. Try again.", refusal: null });
    }
  }

  async function cancel() {
    await fetch(`/api/payments/${props.paymentId}/cancel`, {
      method: "POST",
      headers: { "content-type": "application/json" },
    }).catch(() => {});
    window.location.href = "/payer/dashboard";
  }

  return (
    <div className="flex flex-col gap-stack-lg">
      <AssetPicker
        options={props.assetOptions.map((o) => ({
          asset: o.asset,
          balance: `${o.available} ${o.asset}`,
          canReceive: o.canReceive,
        }))}
        value={props.asset}
        onChange={(asset) => asset !== props.asset && switchAsset(asset)}
        busy={switching || processing}
      />

      <ConversionBreakdown
        amountPhp={amountPhp}
        asset={props.asset}
        quotedRate={dec(props.quotedRate)}
        amountAsset={amountAsset}
        networkFeeXlm={networkFeeXlm}
        escrowFeeXlm={escrowFeeXlm}
      />
      <WalletSourceRow
        publicKey={props.walletPublicKey}
        asset={props.asset}
        availableAsset={availableAsset}
        approxPhp={dec(props.approxPhp)}
        requiredAsset={requiredAsset}
        own={Boolean(props.ownWallet)}
      />

      {expired ? (
        // A payer who stopped to read gets a new price here, without scanning again.
        <div className="flex flex-wrap items-center gap-stack-md">
          <p role="status" className="text-body-md text-on-surface-variant">
            This price ran out.
          </p>
          <Button
            type="button"
            size="md"
            variant="outline-pill"
            disabled={switching || processing}
            onClick={() => switchAsset(props.asset)}
          >
            Get a new price
          </Button>
        </div>
      ) : (
        secondsLeft !== null && (
          <p className="text-body-sm text-on-surface-variant">Rate locked for {secondsLeft}s</p>
        )
      )}
      {!processing && refused && (
        <PaymentRefusalNotice
          refused={refused}
          currentAsset={props.asset}
          busy={switching}
          onPayWith={switchAsset}
          onRetry={() => void switchAsset(refused.refusal?.asset ?? props.asset)}
          onUseHeypayWallet={(asset) => void switchAsset(asset)}
        />
      )}

      {signingStep && (
        <p role="status" className="text-body-md text-on-surface-variant">
          {signingStepNote(signingStep, walletName)}
        </p>
      )}

      <div className="flex flex-wrap gap-stack-md">
        <button
          type="button"
          onClick={props.ownWallet ? signAndPay : confirm}
          disabled={expired || insufficient || processing || switching}
          aria-busy={processing || undefined}
          className="inline-flex min-h-11 flex-1 items-center justify-center gap-stack-sm rounded-full bg-primary px-stack-lg py-4 font-display font-bold text-on-primary disabled:opacity-60"
        >
          {props.ownWallet ? `Sign with ${walletName}` : payLabel}
          <Icon name={props.ownWallet ? "account_balance_wallet" : "lock"} />
        </button>
        {/* Not while a payment is being signed or sent: it may already be on its way. */}
        <button
          type="button"
          onClick={cancel}
          disabled={processing}
          className="inline-flex min-h-11 items-center justify-center rounded-full border-2 border-primary px-stack-lg py-4 font-display font-bold text-primary hover:bg-primary/5 disabled:opacity-60"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
