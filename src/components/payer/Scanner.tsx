"use client";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { useRouter } from "next/navigation";
import jsQR from "jsqr";
import { Button, Icon } from "@/components/ui";
import { dec, displayPhp } from "@/lib/money";
import { readRefusal, type RefusedRequest } from "@/lib/payment-refusal";
import { ScanFrame } from "./ScanFrame";
import { MerchantNotRegistered } from "./MerchantNotRegistered";
import { AmountPrompt } from "./AmountPrompt";
import { PaymentRefusalNotice } from "./PaymentRefusalNotice";
import { FaucetCard } from "./FaucetCard";
import { PayWithChoice, type PayChoice } from "./PayWithChoice";

type Decoded = {
  merchant: { id: string; businessName?: string | null } | null;
  decoded: { amountPhp?: string | null };
  /** Set when the code is a store's checkout, which has a page of its own. */
  checkoutId?: string | null;
};

/** The shop a code led to. */
type Shop = {
  id: string;
  name: string | null;
  /** The code carried its own amount, so there is none to type or change. */
  fixedAmount: boolean;
};

/** Whether a refused payment would go through with more XLM in the wallet. */
function shortOfXlm({ refusal }: RefusedRequest): boolean {
  return (
    refusal?.reason === "insufficient_fee" ||
    (refusal?.reason === "insufficient_balance" && refusal.asset === "XLM")
  );
}

/** Why the camera did not start, and the other way to read a code. */
function cameraProblem(err: unknown): string {
  return (err as { name?: string } | null)?.name === "NotAllowedError"
    ? "HeyPay may not use the camera. Allow it in your browser's settings, or upload a photo of the code."
    : "The camera did not start. Upload a photo of the code instead.";
}

/**
 * Paying a shop's code, up to the confirm screen: scan it, type the amount when
 * the code carries none, and pick a coin when the wallet can pay in more than one.
 * Each step takes over the page, so what is on screen is always the step at hand.
 */
export function Scanner({
  faucetXlm = null,
  limitsNote = null,
}: {
  /** The free test XLM the payer can still claim, or null when there is none to offer. */
  faucetXlm?: string | null;
  /** What one payment, and one day, can come to. */
  limitsNote?: string | null;
}) {
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mountedRef = useRef(false);
  // While a code is being looked up the camera keeps running but frames are not read.
  const resolvingRef = useRef(false);
  // The last code that could not be used, so a camera held on it does not resend it every frame.
  const failedRawRef = useRef<string | null>(null);
  // Monotonic counter so a superseded scan lookup never overwrites a newer one.
  const resolveSeqRef = useRef(0);
  const [cameraOn, setCameraOn] = useState(false);
  // A code is being looked up.
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [notRegistered, setNotRegistered] = useState(false);
  const [shop, setShop] = useState<Shop | null>(null);
  // The amount last asked for, kept so it can be changed or tried in another asset.
  const [amountPhp, setAmountPhp] = useState("");
  const [pricing, setPricing] = useState(false);
  const [refused, setRefused] = useState<{ asset: string; failure: RefusedRequest } | null>(null);
  // More than one asset can pay: the payer picks before a price is locked.
  const [choice, setChoice] = useState<PayChoice[] | null>(null);
  // The asset picked from `choice`, while its price is being locked.
  const [pending, setPending] = useState<string | null>(null);

  // Leaving the scan page must turn the camera off, not leave it running unseen.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopCamera();
    };
  }, []);

  function reset() {
    stopCamera();
    setProblem(null);
    setNotRegistered(false);
    setShop(null);
    setAmountPhp("");
    setRefused(null);
    setChoice(null);
    setPending(null);
  }

  function stopCamera() {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCameraOn(false);
  }

  function decodeImageData(img: ImageData): string | null {
    const result = jsQR(img.data, img.width, img.height);
    return result?.data ?? null;
  }

  async function resolveRaw(raw: string) {
    const seq = ++resolveSeqRef.current;
    resolvingRef.current = true;
    setReading(true);
    setProblem(null);
    setNotRegistered(false);
    setRefused(null);
    setChoice(null);
    setPending(null);
    // A running camera goes on scanning for a code it can use.
    const unusable = (why: string) => {
      if (seq !== resolveSeqRef.current) return;
      failedRawRef.current = raw;
      setProblem(why);
      setReading(false);
    };
    try {
      const res = await fetch("/api/qrph/decode", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ raw }),
      });
      if (seq !== resolveSeqRef.current) return;
      if (!res.ok) {
        unusable(
          res.status === 400
            ? "That is not a QRPH code. Look for the shop's QRPH code and try again."
            : "Could not read this code. Try again.",
        );
        return;
      }
      const data = (await res.json()) as Decoded;
      if (seq !== resolveSeqRef.current) return;
      // The code is read: what comes next is not the scan view, so the camera is done.
      stopCamera();
      if (data.checkoutId) {
        router.push(`/payer/checkout/${data.checkoutId}`);
        return;
      }
      setReading(false);
      if (!data.merchant) {
        setShop(null);
        setNotRegistered(true);
        return;
      }
      const fixed = data.decoded.amountPhp ?? null;
      const found: Shop = {
        id: data.merchant.id,
        name: data.merchant.businessName ?? null,
        fixedAmount: fixed !== null,
      };
      setShop(found);
      if (fixed) void quoteAndGo(found, fixed);
    } catch {
      unusable("Network error. Try again.");
    } finally {
      if (seq === resolveSeqRef.current) resolvingRef.current = false;
    }
  }

  /**
   * Quotes the payment in `asset`. With none given, the server starts it in the
   * one asset the wallet can pay with, or answers with the ones that can.
   */
  async function quoteAndGo(to: Shop, php: string, asset?: string) {
    setAmountPhp(php);
    setPricing(true);
    setRefused(null);
    // Say why, with the way out next to it, as the confirm screen does.
    const refuse = (failure: RefusedRequest) => {
      setRefused({ asset: asset ?? "XLM", failure });
      setChoice(null);
      setPending(null);
      setPricing(false);
    };
    try {
      const res = await fetch("/api/payments/quote", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          merchantId: to.id,
          amountPhp: php,
          ...(asset ? { asset } : { chooseAsset: true }),
        }),
      });
      if (!res.ok) {
        const body: unknown = await res.json().catch(() => null);
        refuse(readRefusal(body, "Could not start payment. Try again."));
        return;
      }
      const { paymentId, choose } = (await res.json()) as {
        paymentId?: string;
        choose?: PayChoice[];
      };
      if (choose) {
        setChoice(choose);
        setPricing(false);
        return;
      }
      // Still "pricing" until the confirm screen takes over, so nothing here can
      // start a second payment meanwhile.
      router.push(`/payer/pay/${paymentId}/confirm`);
    } catch {
      refuse({ message: "Network error. Try again.", refusal: null });
    }
  }

  function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // Let the same photo be picked again after a failed try.
    e.target.value = "";
    if (!file) return;
    setProblem(null);
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return;
      canvas.width = img.width;
      canvas.height = img.height;
      ctx.drawImage(img, 0, 0);
      const raw = decodeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
      if (raw) void resolveRaw(raw);
      else setProblem("No QR code found in that photo. Try one that is closer and sharper.");
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setProblem("That file did not open as a photo. Try another one.");
    };
    img.src = url;
  }

  async function startCamera() {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setProblem(
        "Camera needs a secure (HTTPS) connection. Open the secure URL or upload the QR image.",
      );
      return;
    }
    stopCamera();
    setProblem(null);
    failedRawRef.current = null;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
      });
      // The payer may have left while the permission prompt was open.
      if (!mountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      // A second tap while the first prompt was open must not leave two cameras on.
      stopCamera();
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) {
        stopCamera();
        return;
      }
      video.srcObject = stream;
      await video.play();
      setCameraOn(true);
      const tick = () => {
        // Stopped, or replaced by a newer stream with its own loop.
        if (streamRef.current !== stream) return;
        const canvas = canvasRef.current;
        if (!resolvingRef.current && video.readyState === video.HAVE_ENOUGH_DATA && canvas) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const raw = decodeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
            if (raw && raw !== failedRawRef.current) void resolveRaw(raw);
          }
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    } catch (err) {
      stopCamera();
      setProblem(cameraProblem(err));
    }
  }

  if (notRegistered) return <MerchantNotRegistered onScanAgain={reset} />;

  if (shop && choice) {
    return (
      <PayWithChoice
        heading="h1"
        amountPhp={amountPhp}
        merchantName={shop.name}
        options={choice}
        pending={pending}
        backLabel={shop.fixedAmount ? "Scan again" : "Change amount"}
        onPick={(asset) => {
          setPending(asset);
          void quoteAndGo(shop, amountPhp, asset);
        }}
        // Back to the amount, which shows again once no choice is open.
        onBack={shop.fixedAmount ? reset : () => setChoice(null)}
      />
    );
  }

  if (shop) {
    const refusal = refused && !pricing && (
      <PaymentRefusalNotice
        refused={refused.failure}
        currentAsset={refused.asset}
        busy={pricing}
        onPayWith={(asset) => void quoteAndGo(shop, amountPhp, asset)}
        onRetry={() => void quoteAndGo(shop, amountPhp)}
        onUseHeypayWallet={() => void quoteAndGo(shop, amountPhp)}
      />
    );
    const claimable = refused && !pricing && shortOfXlm(refused.failure) ? faucetXlm : null;
    return (
      <div className="flex flex-col gap-stack-lg">
        <div>
          <h1 className="break-words font-display text-headline-lg-mobile text-balance lg:text-headline-lg">
            Pay {shop.name ?? "this shop"}
          </h1>
          {limitsNote && (
            <p className="mt-stack-sm text-body-sm text-on-surface-variant">{limitsNote}</p>
          )}
        </div>

        {shop.fixedAmount ? (
          <>
            <div>
              <p className="text-label-md uppercase text-on-surface-variant">Amount to pay</p>
              <p className="font-display text-headline-lg text-on-surface">
                {displayPhp(dec(amountPhp))}
              </p>
            </div>
            {pricing && (
              <p
                role="status"
                className="flex items-center gap-stack-sm text-body-md text-on-surface-variant"
              >
                <Icon name="progress_activity" className="animate-spin text-primary" />
                Getting the price…
              </p>
            )}
            {refusal}
          </>
        ) : (
          <AmountPrompt
            // A new shop starts with an empty amount.
            key={shop.id}
            initial={amountPhp}
            busy={pricing}
            refusal={refusal}
            onSubmit={(php) => void quoteAndGo(shop, php)}
          />
        )}

        {claimable && <FaucetCard amountXlm={claimable} />}
        {/* A typed amount is tried again with its own button. */}
        {shop.fixedAmount && refused && !pricing && (claimable || !refused.failure.refusal) && (
          <Button
            type="button"
            className="self-start"
            size="md"
            variant="outline-pill"
            // Claim, then try the same payment again without scanning the code again.
            onClick={() => void quoteAndGo(shop, amountPhp, refused.asset)}
          >
            Try again
          </Button>
        )}

        <button
          type="button"
          onClick={reset}
          disabled={pricing}
          className="inline-flex min-h-11 items-center gap-1 self-start rounded-full px-stack-sm font-display text-body-md font-bold text-primary-ink hover:bg-primary/5 disabled:opacity-50"
        >
          <Icon name="arrow_back" />
          Scan again
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-stack-lg">
      <div>
        <h1 className="font-display text-headline-lg-mobile lg:text-headline-lg">Scan to Pay</h1>
        <p className="mt-stack-sm text-body-md text-on-surface-variant">
          Point your camera at a shop&apos;s QRPH code, or upload a photo of it. You see the exact
          price before you pay.
        </p>
        {limitsNote && (
          <p className="mt-stack-sm text-body-sm text-on-surface-variant">{limitsNote}</p>
        )}
      </div>

      <div className="flex flex-col gap-stack-md">
        <ScanFrame live={cameraOn}>
          <video
            ref={videoRef}
            className="absolute inset-0 h-full w-full object-cover"
            playsInline
            muted
          />
        </ScanFrame>
        <canvas ref={canvasRef} className="hidden" />

        {/* Over the buttons, where a payer who just pressed one is looking. */}
        <div aria-live="polite" className="empty:hidden">
          {reading ? (
            <p className="flex items-center gap-stack-sm text-body-md text-on-surface-variant">
              <Icon name="progress_activity" className="animate-spin text-primary" />
              Finding the shop…
            </p>
          ) : problem ? (
            <p className="flex items-start gap-stack-sm text-body-md text-on-surface">
              <Icon name="info" className="text-primary" />
              {problem}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap gap-stack-sm sm:gap-stack-md">
          <button
            type="button"
            onClick={cameraOn ? stopCamera : startCamera}
            disabled={reading}
            className="inline-flex min-h-11 flex-1 items-center justify-center gap-stack-sm whitespace-nowrap rounded-full bg-primary px-stack-md py-3 font-display font-bold text-on-primary disabled:opacity-60"
          >
            <Icon name={cameraOn ? "close" : "photo_camera"} />
            {cameraOn ? "Stop camera" : "Use camera"}
          </button>
          <label className="inline-flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-stack-sm whitespace-nowrap rounded-full border-2 border-primary px-stack-md py-3 font-display font-bold text-primary-ink hover:bg-primary/5 has-[:disabled]:cursor-default has-[:disabled]:opacity-60">
            <Icon name="upload" />
            Upload image
            <input
              type="file"
              accept="image/*"
              onChange={onFile}
              disabled={reading}
              className="sr-only"
            />
          </label>
        </div>
      </div>
    </div>
  );
}
