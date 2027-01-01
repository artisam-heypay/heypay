"use client";
import { useEffect, useRef, useState } from "react";
import { clsx } from "clsx";
import { useRouter } from "next/navigation";
import { GoogleButton } from "@/components/auth/GoogleButton";
import {
  Button,
  Card,
  CoinLogo,
  FloatingInput,
  HeyPayLogo,
  HeyPayMark,
  Icon,
  Notice,
  PasswordInput,
} from "@/components/ui";
import { makeRequestId, postMoneyRequest } from "@/lib/client/money-request";
import { dec, displayPhp, glanceAmount } from "@/lib/money";
import {
  sendDestinationSchema,
  sendMemoSchema,
  type SendAsset,
  type SendCheckResponse,
  type SendMemo,
  type SendRefusal,
  type SendResponse,
} from "@/lib/send";
import { swapAmountSchema, type SwapRates } from "@/lib/swap";
import type { PasswordProof } from "@/server/auth/password-proof";
import type { PayerTransferListItem } from "@/server/payer/send";
import { AssetPicker } from "./AssetPicker";
import { TransferList } from "./TransferList";

type FieldName = "amount" | "destination" | "memo";
type FieldErrors = Record<FieldName, string | null>;
type FieldDirty = Record<FieldName, boolean>;
type Step = "form" | "review" | "done";

type ApiError = {
  error?: {
    code?: string;
    message?: string;
    details?: { reason?: SendRefusal };
  };
};

const EMPTY_ERRORS: FieldErrors = { amount: null, destination: null, memo: null };
const EMPTY_DIRTY: FieldDirty = { amount: false, destination: false, memo: false };

const OUTCOME_UNKNOWN =
  "We lost the connection, so we do not know yet if this send went through. Check again. It cannot send twice.";
const CHECK_RECENT_SENDS =
  "We do not know yet if this send went through. Check Recent sends before you send again.";

const DIGITS_ONLY = /^\d+$/;

/** "10.0000000" -> "10", "1.5000000" -> "1.5", "0.0000100" -> "0.00001". */
function trimAmount(value: string): string {
  if (!value.includes(".")) return value;
  const trimmed = value.replace(/\.?0+$/, "");
  return trimmed === "" || trimmed === "-" ? "0" : trimmed;
}

function shortAddress(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

/** Split an address into 4-character groups for visual scanning without inserting real spaces. */
function addressGroups(address: string): string[] {
  const groups: string[] = [];
  for (let i = 0; i < address.length; i += 4) {
    groups.push(address.slice(i, i + 4));
  }
  return groups;
}

function buildMemo(raw: string, type: SendMemo["type"]): SendMemo | null {
  const value = raw.trim();
  if (!value) return null;
  // Number (ID) only applies while the memo is digits only.
  return { type: DIGITS_ONLY.test(value) ? type : "text", value };
}

function validateAmount(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return "Enter an amount.";
  const parsed = swapAmountSchema.safeParse(trimmed);
  return parsed.success ? null : (parsed.error.issues[0]?.message ?? "Enter a valid amount.");
}

function validateDestination(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return "Enter a Stellar address.";
  const parsed = sendDestinationSchema.safeParse(trimmed);
  return parsed.success
    ? null
    : (parsed.error.issues[0]?.message ?? "Enter a valid Stellar address.");
}

function validateMemo(raw: string, type: SendMemo["type"]): string | null {
  const memo = buildMemo(raw, type);
  if (!memo) return null;
  const parsed = sendMemoSchema.safeParse(memo);
  return parsed.success ? null : (parsed.error.issues[0]?.message ?? "Enter a valid memo.");
}

const DESTINATION_REFUSALS = new Set<SendRefusal>([
  "own_address",
  "asset_issuer",
  "account_missing",
  "destination_no_trustline",
]);

function refusalField(reason: SendRefusal | undefined): FieldName | null {
  if (!reason) return null;
  if (DESTINATION_REFUSALS.has(reason)) return "destination";
  if (reason === "memo_required") return "memo";
  if (reason === "insufficient_balance") return "amount";
  return null;
}

export type SendAssetSummary = {
  asset: SendAsset;
  /** Available balance, 7dp string. */
  available: string;
  /** Most that can be sent right now (for the Max button), 7dp string; null when Horizon was down. */
  max: string | null;
};

/**
 * Two-step withdraw flow for sending XLM or USDC out of the payer's HeyPay
 * wallet: details -> in-place review with owner check -> plain confirmation.
 */
export function SendPanel({
  assets,
  rates,
  lockedXlm,
  proof,
  username,
  googleNotice = null,
  ownWallet = null,
  recentSends,
}: {
  assets: SendAssetSummary[];
  rates: SwapRates;
  /** XLM that must remain in the wallet as Stellar's reserve, 7dp string, or null when unknown. */
  lockedXlm: string | null;
  proof: PasswordProof;
  /** Shown only to password managers via a hidden username input paired with current-password. */
  username: string;
  /** Error message returned from a failed Google confirmation redirect. */
  googleNotice?: string | null;
  /** Connected non-custodial wallet, offered as a one-tap destination fill. */
  ownWallet?: { address: string; name: string } | null;
  recentSends: PayerTransferListItem[];
}) {
  const router = useRouter();
  const [step, setStep] = useState<Step>("form");
  const [currentProof, setCurrentProof] = useState<PasswordProof>(proof);
  const [confirmNotice, setConfirmNotice] = useState<string | null>(googleNotice);

  // Form values
  const [asset, setAsset] = useState<SendAsset>(assets[0]?.asset ?? "XLM");
  const [amount, setAmount] = useState("");
  const [destination, setDestination] = useState("");
  const [memo, setMemo] = useState("");
  const [memoType, setMemoType] = useState<SendMemo["type"]>("text");

  // Validation & announcements
  const [dirty, setDirty] = useState<FieldDirty>(EMPTY_DIRTY);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>(EMPTY_ERRORS);
  const [formNotice, setFormNotice] = useState<string | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const announceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Review & execution
  const [checking, setChecking] = useState(false);
  const [plan, setPlan] = useState<SendCheckResponse | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  // The send's outcome is not known: it can only be asked about again, as it is.
  const [outcomeOpen, setOutcomeOpen] = useState(false);
  const [unconfirmedMsg, setUnconfirmedMsg] = useState<string | null>(null);
  const [done, setDone] = useState<SendResponse | null>(null);

  const [focusTarget, setFocusTarget] = useState<{
    target: FieldName | "password";
    seq: number;
  } | null>(null);

  // Refs for focus management
  const formHeadingRef = useRef<HTMLHeadingElement>(null);
  const reviewHeadingRef = useRef<HTMLHeadingElement>(null);
  const doneHeadingRef = useRef<HTMLHeadingElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const destinationRef = useRef<HTMLInputElement>(null);
  const memoRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  // Keep currentProof in sync if server refresh updates it (e.g., after Google confirm).
  useEffect(() => {
    setCurrentProof(proof);
  }, [proof]);

  // Clear pending live-region timer on unmount.
  useEffect(() => {
    return () => {
      if (announceTimer.current) clearTimeout(announceTimer.current);
    };
  }, []);

  function focusField(target: FieldName | "password") {
    const map: Record<FieldName | "password", React.RefObject<HTMLInputElement | null>> = {
      amount: amountRef,
      destination: destinationRef,
      memo: memoRef,
      password: passwordRef,
    };
    const el = map[target].current;
    if (el && !el.disabled) {
      el.focus();
    } else {
      // Wait until the step renders and inputs re-enable before focusing.
      setFocusTarget((prev) => ({ target, seq: (prev?.seq ?? 0) + 1 }));
    }
  }

  // Apply deferred focus once inputs are mounted and enabled.
  useEffect(() => {
    if (!focusTarget || checking || sending) return;
    const map: Record<FieldName | "password", React.RefObject<HTMLInputElement | null>> = {
      amount: amountRef,
      destination: destinationRef,
      memo: memoRef,
      password: passwordRef,
    };
    const el = map[focusTarget.target].current;
    if (el && !el.disabled) {
      el.focus();
      setFocusTarget(null);
    }
  }, [focusTarget, step, checking, sending]);

  // Move focus to the new step's heading when transitioning between steps (unless a field was requested).
  const prevStep = useRef<Step>("form");
  useEffect(() => {
    if (prevStep.current === step) return;
    prevStep.current = step;
    if (focusTarget) return;
    if (step === "review") {
      reviewHeadingRef.current?.focus();
    } else if (step === "done") {
      doneHeadingRef.current?.focus();
    } else if (step === "form") {
      formHeadingRef.current?.focus();
    }
  }, [step, focusTarget]);

  function announceError(label: string, message: string) {
    if (announceTimer.current) clearTimeout(announceTimer.current);
    setLiveAnnouncement("");
    announceTimer.current = setTimeout(() => {
      setLiveAnnouncement(`${label}: ${message}`);
    }, 350);
  }

  function clearAnnouncement() {
    if (announceTimer.current) clearTimeout(announceTimer.current);
    setLiveAnnouncement("");
  }

  function worth(value: string, coin: SendAsset): string | null {
    const rate = rates[coin];
    if (!rate) return null;
    try {
      return `≈ ${displayPhp(dec(value).times(rate))}`;
    } catch {
      return null;
    }
  }

  const activeAsset = assets.find((a) => a.asset === asset) ?? assets[0];
  const canUseMax = Boolean(activeAsset?.max && dec(activeAsset.max).greaterThan(0));
  const amountTrimmed = amount.trim();
  const amountValid = swapAmountSchema.safeParse(amountTrimmed).success;
  const amountWorth = amountValid ? worth(amountTrimmed, asset) : null;
  const showMemoTypeChoice = DIGITS_ONLY.test(memo.trim());
  const lockedPositive = lockedXlm !== null && dec(lockedXlm).greaterThan(0);
  const lockedDisplay = lockedXlm !== null ? trimAmount(lockedXlm) : null;
  const hasIssuedHoldings = assets.some(
    (a) => a.asset !== "XLM" && dec(a.available).greaterThan(0),
  );

  function handleAssetChange(next: string) {
    const nextAsset = next as SendAsset;
    setAsset(nextAsset);
    setFormNotice(null);
    // Clear any amount/destination server refusal tied to the previous asset.
    setFieldErrors((prev) => ({ ...prev, amount: null, destination: null }));
  }

  function handleAmountChange(raw: string) {
    const cleaned = raw.trim();
    setAmount(cleaned);
    setDirty((prev) => ({ ...prev, amount: true }));
    setFormNotice(null);
    if (fieldErrors.amount) {
      const nextErr = validateAmount(cleaned);
      setFieldErrors((prev) => ({ ...prev, amount: nextErr }));
      if (!nextErr) clearAnnouncement();
    }
  }

  function handleAmountBlur() {
    if (!dirty.amount) return;
    const err = validateAmount(amount);
    setFieldErrors((prev) => ({ ...prev, amount: err }));
    if (err) announceError(`Amount in ${asset}`, err);
  }

  function handleMax() {
    if (!activeAsset?.max) return;
    const next = trimAmount(activeAsset.max);
    setAmount(next);
    setDirty((prev) => ({ ...prev, amount: true }));
    setFormNotice(null);
    const nextErr = validateAmount(next);
    setFieldErrors((prev) => ({ ...prev, amount: nextErr }));
    if (!nextErr) clearAnnouncement();
    amountRef.current?.focus();
  }

  function handleDestinationChange(raw: string) {
    // Stellar addresses contain no whitespace; trimming immediately handles pasted addresses cleanly.
    const cleaned = raw.trim();
    setDestination(cleaned);
    setDirty((prev) => ({ ...prev, destination: true }));
    setFormNotice(null);
    if (fieldErrors.destination) {
      const nextErr = validateDestination(cleaned);
      setFieldErrors((prev) => ({ ...prev, destination: nextErr }));
      if (!nextErr) clearAnnouncement();
    }
  }

  function handleDestinationBlur() {
    if (!dirty.destination) return;
    const err = validateDestination(destination);
    setFieldErrors((prev) => ({ ...prev, destination: err }));
    if (err) announceError("Stellar address", err);
  }

  function handleUseOwnWallet() {
    if (!ownWallet) return;
    setDestination(ownWallet.address);
    setDirty((prev) => ({ ...prev, destination: true }));
    setFormNotice(null);
    setFieldErrors((prev) => ({ ...prev, destination: null }));
    clearAnnouncement();
    destinationRef.current?.focus();
  }

  function handleMemoChange(raw: string) {
    setMemo(raw);
    setDirty((prev) => ({ ...prev, memo: true }));
    setFormNotice(null);
    if (!DIGITS_ONLY.test(raw.trim())) {
      setMemoType("text");
    }
    if (fieldErrors.memo) {
      const nextErr = validateMemo(raw, DIGITS_ONLY.test(raw.trim()) ? memoType : "text");
      setFieldErrors((prev) => ({ ...prev, memo: nextErr }));
      if (!nextErr) clearAnnouncement();
    }
  }

  function handleMemoBlur() {
    const trimmed = memo.trim();
    if (trimmed !== memo) setMemo(trimmed);
    if (!dirty.memo) return;
    const err = validateMemo(trimmed, memoType);
    setFieldErrors((prev) => ({ ...prev, memo: err }));
    if (err) announceError("Memo", err);
  }

  function handleMemoTypeChange(nextType: SendMemo["type"]) {
    setMemoType(nextType);
    if (fieldErrors.memo) {
      const nextErr = validateMemo(memo, nextType);
      setFieldErrors((prev) => ({ ...prev, memo: nextErr }));
      if (!nextErr) clearAnnouncement();
    }
  }

  async function handleReview(e: React.FormEvent) {
    e.preventDefault();
    if (checking) return;
    setFormNotice(null);
    clearAnnouncement();

    const trimmedMemo = memo.trim();
    if (trimmedMemo !== memo) setMemo(trimmedMemo);

    const errors: FieldErrors = {
      amount: validateAmount(amount),
      destination: validateDestination(destination),
      memo: validateMemo(trimmedMemo, memoType),
    };
    setDirty({ amount: true, destination: true, memo: true });
    setFieldErrors(errors);

    const firstBad = (["amount", "destination", "memo"] as const).find((f) => errors[f]);
    if (firstBad) {
      focusField(firstBad);
      return;
    }

    setChecking(true);
    try {
      const res = await fetch("/api/wallet/send/check", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          asset,
          amount: amount.trim(),
          destination: destination.trim(),
          memo: buildMemo(trimmedMemo, memoType),
        }),
      });
      const body = (await res.json().catch(() => null)) as (SendCheckResponse & ApiError) | null;
      if (!res.ok || !body) {
        const reason = body?.error?.details?.reason;
        const message = body?.error?.message ?? "Could not check this send. Try again.";
        const target = refusalField(reason);
        if (target) {
          setFieldErrors((prev) => ({ ...prev, [target]: message }));
          focusField(target);
        } else {
          setFormNotice(message);
        }
        return;
      }

      setPlan(body);
      setRequestId(makeRequestId());
      setPassword("");
      setPasswordError(null);
      setSendError(null);
      setUnconfirmedMsg(null);
      setStep("review");
    } catch {
      setFormNotice("Connection lost. Check your internet and try again.");
    } finally {
      setChecking(false);
    }
  }

  function handleBackToForm() {
    if (sending) return;
    setPlan(null);
    setRequestId(null);
    setPassword("");
    setPasswordError(null);
    setSendError(null);
    setOutcomeOpen(false);
    setUnconfirmedMsg(null);
    setStep("form");
  }

  function resetAll() {
    setAmount("");
    setDestination("");
    setMemo("");
    setMemoType("text");
    setDirty(EMPTY_DIRTY);
    setFieldErrors(EMPTY_ERRORS);
    setFormNotice(null);
    setPlan(null);
    setRequestId(null);
    setPassword("");
    setPasswordError(null);
    setSendError(null);
    setOutcomeOpen(false);
    setUnconfirmedMsg(null);
    setDone(null);
    clearAnnouncement();
    setStep("form");
  }

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    if (!plan || !requestId || sending || unconfirmedMsg) return;

    if (currentProof === "password" && password.length === 0) {
      setPasswordError("Enter your password.");
      passwordRef.current?.focus();
      return;
    }

    setSending(true);
    setPasswordError(null);
    setSendError(null);
    const reply = await postMoneyRequest<SendResponse>("/api/wallet/send", {
      asset: plan.asset,
      amount: plan.amount,
      destination: plan.destination,
      memo: plan.memo,
      requestId,
      ...(currentProof === "password" ? { password } : {}),
    });
    setSending(false);
    router.refresh();

    if (reply.outcome === "done") {
      setDone(reply.body);
      setPassword("");
      setOutcomeOpen(false);
      setStep("done");
      return;
    }
    if (reply.outcome === "unknown") {
      setOutcomeOpen(true);
      setSendError(OUTCOME_UNKNOWN);
      return;
    }
    const { code, message } = reply;
    const reason = reply.reason as SendRefusal | undefined;
    if (code === "WRONG_PASSWORD") {
      setPassword("");
      setPasswordError(message);
      focusField("password");
      return;
    }
    if (code === "CONFIRM_WITH_GOOGLE") {
      setConfirmNotice(message);
      setCurrentProof("google");
      // Google brings the payer back to an empty form, so this send cannot be asked
      // about again from here.
      if (outcomeOpen) setUnconfirmedMsg(CHECK_RECENT_SENDS);
      return;
    }
    if (reason === "unconfirmed") {
      setUnconfirmedMsg(message);
      return;
    }
    if (reason === "in_progress") {
      setOutcomeOpen(true);
      setSendError(message);
      return;
    }
    if (!reason) {
      // Turned away before the send was looked up: that says nothing about it.
      setSendError(message);
      return;
    }
    // This request is answered for good. Sending again is a new one, reviewed again.
    handleBackToForm();
    const target = refusalField(reason);
    if (target) {
      setFieldErrors((prev) => ({ ...prev, [target]: message }));
      focusField(target);
    } else {
      setFormNotice(message);
    }
  }

  const walletRailCard = (
    <section
      aria-label="HeyPay wallet summary"
      className="tonal-card hidden overflow-hidden rounded-xl lg:block"
    >
      <div className="relative overflow-hidden bg-primary p-stack-lg text-ink">
        <HeyPayMark dot={false} className="absolute -bottom-5 -right-5 h-32 w-32 text-white/25" />
        <div className="relative flex items-center gap-3">
          <HeyPayLogo size={40} className="shrink-0" />
          <div className="min-w-0">
            <h2 className="font-display text-body-lg font-bold">HeyPay wallet</h2>
            <p className="text-body-sm">Held by HeyPay</p>
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-stack-md p-stack-lg">
        <ul className="divide-y divide-outline-variant">
          {assets.map((item) => {
            const phpWorth = worth(item.available, item.asset);
            return (
              <li
                key={item.asset}
                className="flex items-center justify-between gap-stack-md py-2.5 first:pt-0 last:pb-0"
              >
                <span className="flex items-center gap-3">
                  <CoinLogo asset={item.asset} />
                  <span className="font-display text-body-md font-bold">{item.asset}</span>
                </span>
                <span className="flex flex-col items-end">
                  <span
                    className="font-mono text-body-lg font-bold tabular-nums"
                    title={`${item.available} ${item.asset}`}
                  >
                    {glanceAmount(dec(item.available))}
                  </span>
                  {phpWorth && (
                    <span className="font-mono text-body-sm text-on-surface-variant">
                      {phpWorth}
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>

        {asset === "XLM" && lockedPositive && lockedDisplay && (
          <div className="flex flex-col gap-stack-sm border-t border-outline-variant pt-stack-md text-body-sm text-on-surface-variant">
            <p>
              {lockedDisplay} XLM stays in your HeyPay wallet as the Stellar network&apos;s minimum
              balance. You can send everything above that.
            </p>
            {hasIssuedHoldings && (
              <p>
                Using Max also keeps a tiny extra XLM fee so you can still send your USDC
                afterwards.
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );

  // A send that was turned down says why here too: the form is not on screen.
  const googleCardNotice =
    formNotice ??
    fieldErrors.amount ??
    fieldErrors.destination ??
    fieldErrors.memo ??
    confirmNotice;

  const mainCard =
    step === "done" && done ? (
      <Card as="section" className="flex flex-col items-start gap-stack-md">
        <div role="status" className="flex flex-col items-start gap-stack-md">
          <HeyPayLogo size={48} />
          <h2 ref={doneHeadingRef} tabIndex={-1} className="font-display text-headline-md">
            Sent {trimAmount(done.amount)} {done.asset}
          </h2>
          <p className="text-body-md text-on-surface-variant">
            To{" "}
            <span className="font-mono text-mono-data text-on-surface" title={done.destination}>
              {shortAddress(done.destination)}
            </span>
          </p>
        </div>
        <div className="mt-stack-sm flex flex-wrap items-center gap-stack-md">
          <a
            href={done.txUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-stack-sm rounded-full bg-primary px-stack-lg py-3 font-display text-body-md font-bold text-on-primary transition-[filter,transform] hover:brightness-110 active:scale-95"
          >
            View transaction
            <Icon name="open_in_new" className="text-lg" />
          </a>
          <Button type="button" variant="outline-pill" size="md" onClick={resetAll}>
            Send again
          </Button>
        </div>
      </Card>
    ) : currentProof === "google" && !outcomeOpen && !unconfirmedMsg ? (
      <Card as="section" className="flex flex-col gap-stack-md">
        <h2 className="font-display text-headline-md">Confirm it&apos;s you</h2>
        <p className="text-body-md text-on-surface-variant">
          You sign in with Google, so confirm it&apos;s you before sending money out of your HeyPay
          wallet.
        </p>
        {googleCardNotice && <Notice tone="error">{googleCardNotice}</Notice>}
        <div>
          <GoogleButton confirm returnTo="/payer/send" />
        </div>
      </Card>
    ) : step === "review" && plan ? (
      <Card as="section" className="flex flex-col gap-stack-lg">
        <h2
          ref={reviewHeadingRef}
          tabIndex={-1}
          id="send-review-heading"
          className="font-display text-headline-md"
        >
          Review send
        </h2>

        <form
          noValidate
          aria-labelledby="send-review-heading"
          onSubmit={handleSend}
          className="flex flex-col gap-stack-lg"
        >
          <dl className="flex flex-col gap-stack-md rounded-lg bg-surface-container-low p-stack-md">
            <div className="flex flex-wrap items-baseline justify-between gap-x-stack-md">
              <dt className="text-body-sm text-on-surface-variant">Amount</dt>
              <dd className="ml-auto text-right">
                <span className="block font-mono text-body-md font-bold">
                  {plan.amount} {plan.asset}
                </span>
                {worth(plan.amount, plan.asset) && (
                  <span className="text-body-sm text-on-surface-variant">
                    {worth(plan.amount, plan.asset)}
                  </span>
                )}
              </dd>
            </div>

            <div className="flex flex-col gap-1 border-t border-outline-variant pt-stack-sm">
              <dt className="text-body-sm text-on-surface-variant">To</dt>
              <dd className="min-w-0">
                <span className="sr-only">{plan.destination}</span>
                <span aria-hidden="true" className="block font-mono text-mono-data leading-relaxed">
                  {addressGroups(plan.destination).map((group, idx, all) => (
                    <span
                      key={idx}
                      className={clsx(
                        "inline-block",
                        idx < all.length - 1 && "me-1.5",
                        idx === 0 || idx === all.length - 1
                          ? "font-bold text-on-surface"
                          : "font-medium text-on-surface-variant",
                      )}
                    >
                      {group}
                    </span>
                  ))}
                </span>
              </dd>
            </div>

            <div className="flex flex-wrap items-baseline justify-between gap-x-stack-md border-t border-outline-variant pt-stack-sm">
              <dt className="text-body-sm text-on-surface-variant">Memo</dt>
              <dd className="ml-auto text-right font-mono text-mono-data">
                {plan.memo ? (
                  <>
                    {plan.memo.value}
                    {plan.memo.type === "id" && (
                      <span className="ml-1.5 font-sans text-body-sm text-on-surface-variant">
                        (Number ID)
                      </span>
                    )}
                  </>
                ) : (
                  <span className="font-sans text-on-surface-variant">None</span>
                )}
              </dd>
            </div>

            <div className="flex flex-wrap items-baseline justify-between gap-x-stack-md border-t border-outline-variant pt-stack-sm">
              <dt className="text-body-sm text-on-surface-variant">Network fee</dt>
              <dd className="ml-auto font-mono text-mono-data">{trimAmount(plan.feeXlm)} XLM</dd>
            </div>
          </dl>

          {plan.opensAccount && (
            <p className="flex items-start gap-stack-sm rounded-lg border border-outline-variant bg-surface-container-low px-stack-md py-stack-sm text-body-sm text-on-surface">
              <Icon name="info" className="shrink-0 text-xl text-primary-ink" />
              <span className="self-center">This opens a new Stellar account.</span>
            </p>
          )}

          {!plan.memo && (
            <p className="flex items-start gap-stack-sm rounded-lg border border-outline-variant bg-surface-container-low px-stack-md py-stack-sm text-body-sm text-on-surface">
              <Icon name="info" className="shrink-0 text-xl text-on-surface" />
              <span className="self-center">
                No memo added. If this is an exchange address, go back and add the memo.
              </span>
            </p>
          )}

          <p className="text-body-sm text-on-surface-variant">
            Sends cannot be undone. Check the address carefully before sending.
          </p>

          {unconfirmedMsg ? (
            <div className="flex flex-col gap-stack-md">
              <p
                role="status"
                className="flex items-start gap-stack-sm rounded-lg border border-outline-variant bg-surface-container-low px-stack-md py-stack-sm text-body-sm text-on-surface"
              >
                <Icon name="schedule" filled className="shrink-0 text-xl text-primary-ink" />
                <span className="self-center">{unconfirmedMsg}</span>
              </p>
              <div>
                <Button type="button" variant="outline-pill" size="md" onClick={resetAll}>
                  Start a new send
                </Button>
              </div>
            </div>
          ) : (
            <>
              {currentProof === "password" && (
                <div>
                  <input
                    type="text"
                    name="username"
                    autoComplete="username"
                    value={username}
                    readOnly
                    tabIndex={-1}
                    aria-hidden="true"
                    className="sr-only"
                  />
                  <PasswordInput
                    ref={passwordRef}
                    id="send-password"
                    name="password"
                    label="Password"
                    autoComplete="current-password"
                    enterKeyHint="send"
                    value={password}
                    disabled={sending}
                    error={passwordError}
                    aria-invalid={Boolean(passwordError)}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (passwordError) setPasswordError(null);
                    }}
                  />
                </div>
              )}

              {sendError && <Notice tone="error">{sendError}</Notice>}

              <div className="flex flex-col gap-stack-sm sm:flex-row sm:items-center">
                <Button
                  type="submit"
                  longLabel
                  loading={sending}
                  disabled={sending}
                  trailingIcon={outcomeOpen ? undefined : "send"}
                  className="sm:flex-1"
                >
                  {outcomeOpen
                    ? sending
                      ? "Checking…"
                      : "Check again"
                    : sending
                      ? "Sending…"
                      : `Send ${trimAmount(plan.amount)} ${plan.asset}`}
                </Button>
                {!outcomeOpen && (
                  <Button
                    type="button"
                    variant="outline-pill"
                    disabled={sending}
                    onClick={handleBackToForm}
                  >
                    Back
                  </Button>
                )}
              </div>
            </>
          )}
        </form>
      </Card>
    ) : (
      <Card as="section" className="flex flex-col gap-stack-lg">
        <h2
          ref={formHeadingRef}
          tabIndex={-1}
          id="send-form-heading"
          className="font-display text-headline-md"
        >
          Send from HeyPay wallet
        </h2>

        <form
          noValidate
          aria-labelledby="send-form-heading"
          onSubmit={handleReview}
          className="flex flex-col gap-stack-lg"
        >
          {assets.length > 1 ? (
            <AssetPicker
              label="Asset"
              options={assets.map((item) => ({
                asset: item.asset,
                balance: `${item.available} ${item.asset}`,
                worth: worth(item.available, item.asset),
              }))}
              value={asset}
              onChange={handleAssetChange}
              busy={checking}
            />
          ) : (
            activeAsset && (
              <p className="text-body-sm text-on-surface-variant">
                Available:{" "}
                <span className="font-mono text-mono-data text-on-surface">
                  {activeAsset.available} {activeAsset.asset}
                </span>
                {worth(activeAsset.available, activeAsset.asset) &&
                  ` (${worth(activeAsset.available, activeAsset.asset)})`}
              </p>
            )
          )}

          <div className="flex flex-col gap-stack-sm">
            <FloatingInput
              ref={amountRef}
              id="send-amount"
              name="amount"
              label={`Amount in ${asset}`}
              inputMode="decimal"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="next"
              value={amount}
              disabled={checking}
              error={fieldErrors.amount}
              aria-invalid={Boolean(fieldErrors.amount)}
              aria-describedby={
                clsx(
                  amountWorth && "send-amount-worth",
                  asset === "XLM" && lockedPositive && "send-xlm-reserve",
                ) || undefined
              }
              className={canUseMax ? "pr-20" : undefined}
              trailing={
                canUseMax ? (
                  <button
                    type="button"
                    disabled={checking}
                    onClick={handleMax}
                    className="absolute inset-y-0 right-1 inline-flex min-h-11 min-w-12 items-center justify-center rounded-lg px-3 font-display text-body-sm font-bold text-primary-ink hover:bg-primary/5 disabled:opacity-50"
                  >
                    Max
                  </button>
                ) : undefined
              }
              onChange={(e) => handleAmountChange(e.target.value)}
              onBlur={handleAmountBlur}
            />
            {amountWorth && (
              <p id="send-amount-worth" className="text-body-sm text-on-surface-variant">
                {amountWorth}
              </p>
            )}
            {asset === "XLM" && lockedPositive && lockedDisplay && (
              <p id="send-xlm-reserve" className="text-body-sm text-on-surface-variant lg:hidden">
                {lockedDisplay} XLM stays in your wallet as Stellar&apos;s minimum balance.
              </p>
            )}
          </div>

          <div className="flex flex-col gap-stack-sm">
            <FloatingInput
              ref={destinationRef}
              id="send-destination"
              name="destination"
              label="Stellar address"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="next"
              value={destination}
              disabled={checking}
              error={fieldErrors.destination}
              aria-invalid={Boolean(fieldErrors.destination)}
              onChange={(e) => handleDestinationChange(e.target.value)}
              onBlur={handleDestinationBlur}
            />
            {ownWallet && (
              <div>
                <button
                  type="button"
                  disabled={checking}
                  onClick={handleUseOwnWallet}
                  className="inline-flex min-h-11 items-center gap-stack-sm rounded-lg px-2 text-left text-body-sm font-medium text-primary-ink underline underline-offset-4 hover:bg-primary/5 disabled:opacity-50"
                >
                  <Icon name="account_balance_wallet" className="shrink-0 text-lg" />
                  <span>
                    Use my {ownWallet.name} address ({shortAddress(ownWallet.address)})
                  </span>
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-stack-sm">
            <FloatingInput
              ref={memoRef}
              id="send-memo"
              name="memo"
              label="Memo (optional)"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="done"
              value={memo}
              disabled={checking}
              error={fieldErrors.memo}
              aria-invalid={Boolean(fieldErrors.memo)}
              aria-describedby="send-memo-hint"
              onChange={(e) => handleMemoChange(e.target.value)}
              onBlur={handleMemoBlur}
            />
            <p id="send-memo-hint" className="text-body-sm text-on-surface-variant">
              Exchanges such as Coins.ph or Binance often need a memo. Without it your money can be
              lost.
            </p>
            {showMemoTypeChoice && (
              <fieldset disabled={checking} className="mt-1">
                <legend className="text-label-md text-on-surface-variant">Memo type</legend>
                <div className="mt-stack-sm inline-flex rounded-full bg-surface-container p-1">
                  {(
                    [
                      { value: "text", label: "Text" },
                      { value: "id", label: "Number (ID)" },
                    ] as const
                  ).map((opt) => (
                    <label
                      key={opt.value}
                      className={clsx(
                        "relative flex min-h-11 cursor-pointer items-center justify-center rounded-full px-stack-md text-body-sm font-semibold transition-colors",
                        memoType === opt.value
                          ? "bg-surface-container-lowest text-on-surface"
                          : "text-on-surface-variant hover:text-on-surface",
                      )}
                    >
                      <input
                        type="radio"
                        name="send-memo-type"
                        value={opt.value}
                        checked={memoType === opt.value}
                        onChange={() => handleMemoTypeChange(opt.value)}
                        className="sr-only"
                      />
                      {opt.label}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
          </div>

          {formNotice && <Notice tone="error">{formNotice}</Notice>}

          <Button type="submit" loading={checking} trailingIcon="arrow_forward">
            {checking ? "Checking…" : "Review"}
          </Button>
        </form>
      </Card>
    );

  return (
    <>
      <div aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </div>
      {/* ph-no-capture: analytics must not read addresses and amounts off what is clicked. */}
      <div className="ph-no-capture grid grid-cols-1 items-start gap-stack-lg lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="min-w-0">{mainCard}</div>
        <aside className="flex min-w-0 flex-col gap-stack-lg">
          {walletRailCard}
          <Card as="section" className="flex flex-col gap-stack-md">
            <h2 className="font-display text-headline-md">Recent sends</h2>
            <TransferList initial={recentSends} dateFormat="dayTime" />
          </Card>
        </aside>
      </div>
    </>
  );
}
