"use client";
import { useEffect, useState } from "react";
import { clsx } from "clsx";
import { useRouter } from "next/navigation";
import { Button, Card, FloatingInput, Icon, Notice } from "@/components/ui";
import { makeRequestId, postMoneyRequest } from "@/lib/client/money-request";
import { dec, displayPhp } from "@/lib/money";
import {
  swapAmountSchema,
  swapPhpSchema,
  type SwapAsset,
  type SwapQuoteResponse,
  type SwapRates,
  type SwapRequest,
  type SwapResponse,
} from "@/lib/swap";
import { AssetPicker } from "./AssetPicker";
import { TurnOnAsset } from "./TurnOnAsset";

/** What the payer types the amount in: the coin, or the pesos it is worth. */
type Unit = "coin" | "php";
type ApiError = { error?: { message?: string; details?: { reason?: string } } };

/** How long to wait after the last keystroke before asking for a quote. */
const QUOTE_DELAY_MS = 400;
/** A quote left on screen is asked for again this often, so it stays current. */
const QUOTE_REFRESH_MS = 15_000;

const OUTCOME_UNKNOWN =
  "We lost the connection, so we do not know yet if this swap went through. Check again. It cannot swap twice.";

/** A confirmed swap whose outcome is not known yet. */
type OpenSwap = {
  request: SwapRequest;
  message: string;
  /** The server has it on record with its coins on hold, and finishes it by itself. */
  held: boolean;
};

const other = (asset: SwapAsset): SwapAsset => (asset === "XLM" ? "USDC" : "XLM");

/**
 * Swaps XLM for USDC or USDC for XLM inside the payer's wallet. Until USDC is
 * turned on the wallet can neither receive nor hold it, so the form is replaced
 * by the one step that fixes that.
 */
export function SwapPanel({
  balances,
  rates,
  usdcOn,
  trustlineTxUrl = null,
  testnet = false,
}: {
  /** What the wallet can spend of each asset, 7dp strings. */
  balances: Record<SwapAsset, string>;
  rates: SwapRates;
  usdcOn: boolean;
  trustlineTxUrl?: string | null;
  /** On Testnet the DEX is not a market, and the payer is told so. */
  testnet?: boolean;
}) {
  const router = useRouter();
  const [on, setOn] = useState(usdcOn);

  if (!on) {
    return (
      <Card className="flex flex-col gap-stack-md">
        <h2 className="font-display text-headline-md">Turn on USDC to swap</h2>
        <TurnOnAsset
          asset="USDC"
          on={false}
          txUrl={trustlineTxUrl}
          onTurnedOn={() => {
            setOn(true);
            router.refresh();
          }}
        />
      </Card>
    );
  }
  return (
    <SwapForm
      balances={balances}
      rates={rates}
      testnet={testnet}
      onSwapped={() => router.refresh()}
    />
  );
}

function SwapForm({
  balances,
  rates,
  testnet,
  onSwapped,
}: {
  balances: Record<SwapAsset, string>;
  rates: SwapRates;
  testnet: boolean;
  onSwapped: () => void;
}) {
  const [from, setFrom] = useState<SwapAsset>("XLM");
  const [unit, setUnit] = useState<Unit>("coin");
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState<SwapQuoteResponse | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [quoting, setQuoting] = useState(false);
  // Bumped to ask for the same quote again after the price changed.
  const [quoteRound, setQuoteRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<OpenSwap | null>(null);
  const [done, setDone] = useState<SwapResponse | null>(null);

  const to = other(from);
  const inPesos = unit === "php";
  const parsedAmount = (inPesos ? swapPhpSchema : swapAmountSchema).safeParse(amount);
  const valid = parsedAmount.success;
  const amountError =
    amount.trim().length > 0 && !valid
      ? (parsedAmount.error.issues[0]?.message ?? "Enter a valid amount.")
      : null;

  useEffect(() => {
    if (!valid || open) return;
    const controller = new AbortController();
    async function load() {
      setQuoting(true);
      try {
        const params = new URLSearchParams({ from, [inPesos ? "php" : "amount"]: amount.trim() });
        const res = await fetch(`/api/wallet/swap/quote?${params}`, { signal: controller.signal });
        const body = (await res.json().catch(() => null)) as (SwapQuoteResponse & ApiError) | null;
        if (controller.signal.aborted) return;
        if (!res.ok || !body) {
          setQuote(null);
          setQuoteError(body?.error?.message ?? "Could not get a price. Try again.");
          return;
        }
        setQuote(body);
        setQuoteError(null);
      } catch {
        if (controller.signal.aborted) return;
        setQuote(null);
        setQuoteError("Network error. Try again.");
      } finally {
        if (!controller.signal.aborted) setQuoting(false);
      }
    }
    const first = setTimeout(load, QUOTE_DELAY_MS);
    const refresh = setInterval(load, QUOTE_REFRESH_MS);
    return () => {
      controller.abort();
      clearTimeout(first);
      clearInterval(refresh);
    };
  }, [from, inPesos, amount, valid, open, quoteRound]);

  function reset(next: { from?: SwapAsset; unit?: Unit; amount?: string }) {
    if (next.from) setFrom(next.from);
    if (next.unit) setUnit(next.unit);
    if (next.amount !== undefined) setAmount(next.amount);
    // The quote on screen was for the old numbers.
    setQuote(null);
    setQuoteError(null);
    setError(null);
    setOpen(null);
    setDone(null);
  }

  async function swap(request: SwapRequest) {
    setBusy(true);
    setError(null);
    setDone(null);
    const reply = await postMoneyRequest<SwapResponse>("/api/wallet/swap", request);
    if (reply.outcome === "done") {
      setOpen(null);
      setDone(reply.body);
      setAmount("");
      setQuote(null);
    } else if (reply.outcome === "unknown") {
      setOpen({ request, message: OUTCOME_UNKNOWN, held: false });
    } else if (reply.reason === "unconfirmed") {
      setOpen({ request, message: reply.message, held: true });
    } else if (reply.reason === "in_progress" || (open && !reply.reason)) {
      // Turned away before the swap was looked up: that says nothing about it.
      setOpen({ request, message: reply.message, held: false });
    } else {
      setOpen(null);
      setError(reply.message);
      setQuoteRound((n) => n + 1);
    }
    // Even a failed swap can have cost the network fee.
    onSwapped();
    setBusy(false);
  }

  // Shown only for the numbers still in the form.
  const current =
    valid && quote?.from === from && Number(inPesos ? quote.php : quote.amount) === Number(amount)
      ? quote
      : null;

  const locked = busy || open !== null;

  // A quote brings newer prices than the page was opened with.
  const prices = quote?.rates ?? rates;
  /** About what an amount of a coin is worth in pesos; null while it has no price. */
  function worth(value: string, asset: SwapAsset): string | null {
    const price = prices[asset];
    return price && `≈ ${displayPhp(dec(value).times(price))}`;
  }

  return (
    <Card className="flex flex-col gap-stack-lg">
      <AssetPicker
        label="Swap from"
        options={(["XLM", "USDC"] as const).map((asset) => ({
          asset,
          balance: `${balances[asset]} ${asset}`,
          worth: worth(balances[asset], asset),
        }))}
        value={from}
        onChange={(asset) => reset({ from: asset as SwapAsset })}
        busy={locked}
      />

      <div className="flex flex-col gap-stack-sm">
        {(rates[from] || inPesos) && (
          <fieldset disabled={locked} className="mb-stack-sm">
            <legend className="text-label-md text-on-surface-variant">Type the amount in</legend>
            <div className="mt-stack-sm inline-flex rounded-full bg-surface-container p-1">
              {(["coin", "php"] as const).map((option) => (
                <label
                  key={option}
                  className={clsx(
                    "relative flex min-h-11 min-w-20 cursor-pointer items-center justify-center rounded-full px-stack-md text-body-md font-semibold transition-colors",
                    unit === option
                      ? "bg-surface-container-lowest text-on-surface shadow-sm"
                      : "text-on-surface-variant hover:text-on-surface",
                  )}
                >
                  <input
                    type="radio"
                    name="swap-unit"
                    className="sr-only"
                    checked={unit === option}
                    // The number typed so far counted the other unit.
                    onChange={() => reset({ unit: option, amount: "" })}
                  />
                  {option === "coin" ? from : "PHP"}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <FloatingInput
          id="swap-amount"
          label={`Amount in ${inPesos ? "PHP" : from}`}
          inputMode="decimal"
          autoComplete="off"
          value={amount}
          disabled={locked}
          error={amountError}
          onChange={(e) => reset({ amount: e.target.value })}
          aria-describedby="swap-direction"
        />
        <p id="swap-direction" className="text-body-sm text-on-surface-variant">
          {from} to {to}
        </p>
      </div>

      <div aria-live="polite" className="flex flex-col gap-stack-sm">
        {current ? (
          <>
            <dl className="flex flex-col gap-stack-sm rounded-lg bg-surface-container-low p-stack-md">
              <QuoteRow
                label={current.mode === "strict_send" ? "You pay" : "You pay at most"}
                value={`${current.amount} ${from}`}
                worth={worth(current.amount, from)}
              />
              {current.mode === "strict_send" && (
                <QuoteRow
                  label="You get about"
                  value={`${current.estimated} ${to}`}
                  worth={worth(current.estimated, to)}
                />
              )}
              <QuoteRow
                // Sending a fixed amount gets at least this; asking for a fixed amount gets it exactly.
                label={current.mode === "strict_send" ? "You get at least" : "You get"}
                value={`${current.minReceived} ${to}`}
                worth={worth(current.minReceived, to)}
                strong
              />
            </dl>
            <p className="text-body-sm text-on-surface-variant">
              {current.mode === "strict_send"
                ? `You pay ${current.amount} ${from} plus a small Stellar network fee in XLM. If the price moves and you would get less than that, nothing is swapped.`
                : `You get exactly this amount plus a small Stellar network fee in XLM. Any ${from} the swap does not need stays in your wallet.`}
            </p>
          </>
        ) : quoteError && valid ? (
          <Notice tone="error">{quoteError}</Notice>
        ) : (
          valid &&
          quoting && <p className="text-body-sm text-on-surface-variant">Getting a price…</p>
        )}
      </div>

      {testnet && (
        <p className="flex items-start gap-stack-sm text-body-sm text-on-surface-variant">
          <Icon name="info" />
          <span>
            Testnet prices do not reflect market prices. Each direction is filled from the test
            offers available at the time, so the two rates may differ from each other and from the
            actual market price.
          </span>
        </p>
      )}

      {open ? (
        <>
          <Notice tone="error">{open.message}</Notice>
          <div className="flex flex-col gap-stack-sm sm:flex-row sm:items-center">
            <Button
              type="button"
              className="sm:flex-1"
              onClick={() => swap(open.request)}
              loading={busy}
            >
              {busy ? "Checking…" : "Check again"}
            </Button>
            {open.held && (
              <Button
                type="button"
                variant="outline-pill"
                disabled={busy}
                onClick={() => reset({ amount: "" })}
              >
                Start a new swap
              </Button>
            )}
          </div>
        </>
      ) : (
        <Button
          type="button"
          onClick={() =>
            current &&
            swap({
              requestId: makeRequestId(),
              from,
              amount: current.amount,
              minReceived: current.minReceived,
            })
          }
          loading={busy}
          disabled={!current}
          trailingIcon="swap_horiz"
        >
          {busy ? "Swapping…" : `Swap to ${to}`}
        </Button>
      )}

      {error && <Notice tone="error">{error}</Notice>}
      {done && (
        <Notice tone="ok">
          Swapped {done.sent} {done.from} for {done.received} {done.to}.{" "}
          <a
            href={done.txUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded font-medium text-primary-ink underline"
          >
            View transaction
          </a>
        </Notice>
      )}
    </Card>
  );
}

function QuoteRow({
  label,
  value,
  worth,
  strong,
}: {
  label: string;
  value: string;
  /** About what `value` is worth in pesos, when that is known. */
  worth: string | null;
  strong?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-stack-md">
      <dt className="text-body-sm text-on-surface-variant">{label}</dt>
      <dd className="ml-auto text-right">
        <span className={clsx("block font-mono text-mono-data", strong && "font-bold")}>
          {value}
        </span>
        {worth && <span className="text-body-sm text-on-surface-variant">{worth}</span>}
      </dd>
    </div>
  );
}
