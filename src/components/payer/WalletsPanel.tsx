"use client";
import { useState } from "react";
import Link from "next/link";
import { clsx } from "clsx";
import { dec, displayPhp, glanceAmount } from "@/lib/money";
import { CoinLogo, HeyPayLogo, HeyPayMark, Icon, PesoChange } from "@/components/ui";
import { useOwnWalletName } from "@/components/wallet/OwnWalletName";
import type { HoldingsSnapshot } from "./HoldingsLive";
import { useLiveHoldings } from "./useLiveHoldings";
import { WalletModeButton } from "./WalletModeButton";

/** The payer's own wallet, when one is connected. */
export type OwnWalletView = {
  address: string;
  /** What it held when the page was drawn; null when Stellar could not be read. */
  holdings: HoldingsSnapshot | null;
};

const iconButton =
  "-my-3 inline-flex h-11 w-11 items-center justify-center rounded-lg hover:bg-white/30";

const pill =
  "inline-flex min-h-11 items-center gap-stack-sm rounded-full px-stack-md py-2 font-display font-bold";

function formatAmount(balance: string): string {
  return glanceAmount(dec(balance));
}

function shortAddress(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

// Each wallet is read again on its own: HeyPay's ledger is cheap to ask, the
// chain less so.
function readHeyPay(body: unknown): HoldingsSnapshot | undefined {
  const data = body as {
    totalPhp?: string;
    dayChangePhp?: string | null;
    hasUnpricedBalance?: boolean;
    assets?: {
      asset: string;
      balance: string;
      valuePhp: string | null;
      dayChangePhp?: string | null;
      rate: string | null;
    }[];
  } | null;
  if (!data?.assets || data.totalPhp === undefined) return undefined;
  return {
    totalPhp: data.totalPhp,
    dayChangePhp: data.dayChangePhp,
    hasUnpricedBalance: Boolean(data.hasUnpricedBalance),
    tokens: data.assets.map((a) => ({
      asset: a.asset,
      balance: a.balance,
      valuePhp: a.valuePhp,
      dayChangePhp: a.dayChangePhp,
      rate: a.rate,
    })),
  };
}

function readOwn(body: unknown): HoldingsSnapshot | null | undefined {
  const data = body as { holdings?: HoldingsSnapshot | null; readable?: boolean } | null;
  // A failed read keeps the balance already shown.
  return data?.readable ? (data.holdings ?? null) : undefined;
}

/**
 * The payer's wallets side by side: their own wallet (Freighter, or Lantern
 * inside Lantern), when one is connected, and the HeyPay wallet. Both are laid
 * out the same way and kept to what a glance needs: whose wallet it is, its
 * balance, and whether payments come from it. The balances are never added together, because who can move
 * the money differs.
 */
export function WalletsPanel({
  paysWithOwn,
  heypay,
  own,
  canSwap,
  canSend = true,
}: {
  /** Whether payments come from the payer's own wallet rather than the HeyPay wallet. */
  paysWithOwn: boolean;
  heypay: HoldingsSnapshot;
  /** Null when no wallet of their own is connected yet. */
  own: OwnWalletView | null;
  /** Whether the HeyPay wallet can swap (USDC is enabled). */
  canSwap: boolean;
  /** Whether the HeyPay wallet can send assets out. */
  canSend?: boolean;
}) {
  const heypayCard = (
    <HeyPayWalletCard
      holdings={heypay}
      selected={!paysWithOwn}
      canSwap={canSwap}
      canSend={canSend}
    />
  );
  const ownCard = own ? <OwnWalletCard own={own} selected={paysWithOwn} /> : <ConnectWalletCard />;

  return (
    <section aria-labelledby="wallets-heading" className="h-full">
      <h2 id="wallets-heading" className="sr-only">
        Your wallets
      </h2>
      <div
        className={clsx(
          "grid h-full grid-cols-1 gap-stack-md",
          own ? "md:grid-cols-2" : "grid-rows-[1fr_auto]",
        )}
      >
        {paysWithOwn ? (
          <>
            {ownCard}
            {heypayCard}
          </>
        ) : (
          <>
            {heypayCard}
            {ownCard}
          </>
        )}
      </div>
    </section>
  );
}

function OwnWalletCard({ own, selected }: { own: OwnWalletView; selected: boolean }) {
  const holdings = useLiveHoldings(own.holdings, "/api/wallet/external", readOwn, 30_000);
  const [copied, setCopied] = useState(false);
  const walletName = useOwnWalletName();

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(own.address);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard refused: the full address is in the title and in Settings.
    }
  }

  return (
    <WalletCard
      brand={
        <span
          aria-hidden
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-white"
        >
          <Icon name="account_balance_wallet" />
        </span>
      }
      title={walletName}
      testId="wallet-own"
      subtitle={
        <span className="flex items-center gap-1">
          <span className="whitespace-nowrap font-mono text-mono-data" title={own.address}>
            {shortAddress(own.address)}
          </span>
          <button type="button" onClick={copyAddress} className={iconButton}>
            <Icon name={copied ? "check" : "content_copy"} className="text-lg" />
            <span className="sr-only">{copied ? "Address copied" : "Copy wallet address"}</span>
          </button>
        </span>
      }
      selected={selected}
      holdings={holdings}
      unreadable="Can't read Stellar right now."
      action={selected ? null : <WalletModeButton to="EXTERNAL">Use this wallet</WalletModeButton>}
    />
  );
}

function HeyPayWalletCard({
  holdings: initial,
  selected,
  canSwap,
  canSend,
}: {
  holdings: HoldingsSnapshot;
  selected: boolean;
  canSwap: boolean;
  canSend: boolean;
}) {
  const holdings = useLiveHoldings(initial, "/api/wallet", readHeyPay, 15_000);
  const sendLink = canSend ? (
    <Link
      href="/payer/send"
      className={clsx(pill, "border-2 border-primary text-primary-ink hover:bg-primary/5")}
    >
      <Icon name="send" className="text-xl" />
      Send
    </Link>
  ) : null;
  return (
    <WalletCard
      brand={<HeyPayLogo size={44} className="shrink-0" />}
      title="HeyPay wallet"
      testId="wallet-heypay"
      subtitle="Held by HeyPay"
      selected={selected}
      holdings={holdings}
      action={
        selected ? (
          <div className="flex flex-wrap gap-stack-sm">
            <Link
              href="/payer/prefund"
              className={clsx(pill, "bg-ink text-on-ink hover:bg-ink-raised")}
            >
              <Icon name="add_circle" className="text-xl" />
              Add money
            </Link>
            {sendLink}
            {canSwap && (
              <Link
                href="/payer/swap"
                className={clsx(
                  pill,
                  "border-2 border-primary text-primary-ink hover:bg-primary/5",
                )}
              >
                <Icon name="swap_horiz" className="text-xl" />
                Swap
              </Link>
            )}
          </div>
        ) : (
          // Keep Send available even when payments come from their own wallet,
          // so a balance left in HeyPay is never trapped there.
          <div className="flex flex-wrap gap-stack-sm">
            <WalletModeButton to="CUSTODIAL">Use this wallet</WalletModeButton>
            {sendLink}
          </div>
        )
      }
    />
  );
}

/**
 * One wallet, laid out the same way for both kinds: name and owner, whether
 * payments come from it, its balance, and at most one row of actions.
 */
function WalletCard({
  brand,
  title,
  subtitle,
  selected,
  holdings,
  unreadable,
  action,
  testId,
}: {
  /** Whose wallet it is, as a picture. */
  brand: React.ReactNode;
  title: string;
  subtitle: React.ReactNode;
  selected: boolean;
  holdings: HoldingsSnapshot | null;
  /** Shown instead of the balance when it could not be read. */
  unreadable?: string;
  action: React.ReactNode;
  testId: string;
}) {
  return (
    <article
      aria-label={`${title}${selected ? ", in use for payments" : ""}`}
      data-testid={testId}
      className="tonal-card @container min-w-0 overflow-hidden rounded-xl"
    >
      {/* The only wallet has the whole row, so its coins go beside its total. */}
      <div className="flex h-full flex-col @xl:flex-row">
        <div
          className={clsx(
            "relative flex flex-col justify-between gap-stack-lg overflow-hidden p-stack-lg text-ink @xl:w-1/2",
            selected ? "bg-primary" : "bg-tint",
          )}
        >
          {selected && (
            <HeyPayMark
              dot={false}
              className="absolute -bottom-5 -right-5 h-36 w-36 text-white/25"
            />
          )}
          <div className="relative flex items-start justify-between gap-stack-sm">
            <div className="flex min-w-0 items-center gap-3">
              {brand}
              <div className="min-w-0">
                <h3 className="font-display text-body-lg font-bold">{title}</h3>
                <div className="text-body-sm">{subtitle}</div>
              </div>
            </div>
            {selected && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-ink px-3 py-1 text-label-md text-on-ink">
                <Icon name="check" className="text-sm" />
                In use
              </span>
            )}
          </div>
          {holdings ? (
            <div className="relative">
              {/* The one number a glance needs, so it comes first and largest. */}
              <p className="flex flex-col" data-testid={`${testId}-total`}>
                <span className="text-body-sm font-medium">
                  {holdings.hasUnpricedBalance ? "Partial total" : "Total"}
                </span>
                <span className="font-display text-headline-lg font-bold tabular-nums">
                  ≈ {displayPhp(dec(holdings.totalPhp))}
                </span>
              </p>
              {holdings.dayChangePhp && (
                <p className="mt-1 flex flex-wrap items-center gap-stack-sm text-body-sm">
                  <PesoChange change={holdings.dayChangePhp} value={holdings.totalPhp} chip />
                  past 24 hours
                </p>
              )}
            </div>
          ) : (
            <p role="status" className="relative text-body-md">
              {unreadable}
            </p>
          )}
        </div>

        <div className="flex flex-1 flex-col gap-stack-md p-stack-lg pt-stack-sm">
          {holdings && (
            <ul className="divide-y divide-outline-variant">
              {holdings.tokens.map((t) => (
                <li
                  key={t.asset}
                  className="flex items-center justify-between gap-stack-md py-3"
                  data-testid={`${testId}-${t.asset}`}
                >
                  <span className="flex items-center gap-3">
                    <CoinLogo asset={t.asset} />
                    <span className="font-display text-body-md font-bold">{t.asset}</span>
                  </span>
                  <span className="flex flex-col items-end">
                    <span
                      className="font-mono text-body-lg font-bold"
                      title={`${t.balance} ${t.asset}`}
                    >
                      {formatAmount(t.balance)}
                    </span>
                    <span className="font-mono text-body-sm text-on-surface-variant">
                      {t.valuePhp === null ? "No rate" : `≈ ${displayPhp(dec(t.valuePhp))}`}
                    </span>
                    {t.dayChangePhp && t.valuePhp !== null && dec(t.valuePhp).greaterThan(0) && (
                      <PesoChange
                        change={t.dayChangePhp}
                        value={t.valuePhp}
                        className="text-body-sm"
                      />
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {action && <div className="mt-auto">{action}</div>}
        </div>
      </div>
    </article>
  );
}

/** Where the payer's own wallet goes when none is connected yet. */
function ConnectWalletCard() {
  const walletName = useOwnWalletName();
  return (
    <article
      aria-label="Your own wallet, not connected"
      data-testid="wallet-own-connect"
      className="flex min-w-0 flex-wrap items-center justify-between gap-stack-md rounded-xl border-2 border-dashed border-outline-variant p-stack-lg"
    >
      <div className="flex items-center gap-stack-sm">
        <Icon name="account_balance_wallet" className="text-3xl text-primary-ink" />
        <div>
          <h3 className="font-display text-body-lg font-bold">Your own wallet</h3>
          <p className="text-body-sm text-on-surface-variant">Pay from {walletName}</p>
        </div>
      </div>
      <div>
        <Link
          href="/payer/settings"
          className={clsx(pill, "border-2 border-primary text-primary-ink hover:bg-primary/5")}
        >
          Connect
          <Icon name="arrow_forward" />
        </Link>
      </div>
    </article>
  );
}
