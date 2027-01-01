import type { Metadata } from "next";
import Link from "next/link";
import { requireRole } from "@/server/auth/sessions";
import { Role } from "@/generated/prisma/client";
import { Icon } from "@/components/ui";
import { getRecentPayments } from "@/server/payer/data";
import { getHoldings, getOwnWalletHoldings, holdingsSnapshot } from "@/server/payer/holdings";
import { getFaucetStatus } from "@/server/payer/faucet";
import { sendsAvailable } from "@/server/payer/send";
import { getOwnWallet, nonCustodialEnabled, ownWalletAccount } from "@/server/wallet/external";
import { isMainnet } from "@/server/stellar/horizon";
import { HeroBalanceCard } from "@/components/payer/HeroBalanceCard";
import { ScanQrphCard } from "@/components/payer/ScanQrphCard";
import { RecentPaymentsList } from "@/components/payer/RecentPaymentsList";
import { NetworkStatus } from "@/components/payer/NetworkStatus";
import { FaucetCard } from "@/components/payer/FaucetCard";
import { WalletsPanel } from "@/components/payer/WalletsPanel";

export const metadata: Metadata = { title: "Dashboard" };

export default async function PayerDashboardPage() {
  const user = await requireRole(Role.PAYER);
  // The payer's own wallet, offered while NONCUSTODIAL_ENABLED is on.
  const own = nonCustodialEnabled() ? await getOwnWallet(user.id) : null;
  const connected = own?.externalPublicKey ?? null;
  // Their payments come from it only while they chose it.
  const paysWithOwn = Boolean(own && ownWalletAccount(own));

  const [holdings, recent, faucet, ownHoldings] = await Promise.all([
    getHoldings(user.id),
    getRecentPayments(user.id, 5),
    getFaucetStatus(user.id),
    // Read from Stellar; null when it cannot be read, so it is never shown as empty.
    connected ? getOwnWalletHoldings(connected).catch(() => null) : null,
  ]);

  const snapshot = holdingsSnapshot(holdings);
  const ownSnapshot = ownHoldings ? holdingsSnapshot(ownHoldings) : null;
  const canSend = sendsAvailable();
  // The faucet funds the HeyPay wallet, so it is only offered while payments come from it.
  const fundsHeyPay = Boolean(holdings) && !paysWithOwn;
  const activeTotalPhp = paysWithOwn
    ? Number(ownSnapshot?.totalPhp ?? 0)
    : Number(snapshot.totalPhp);

  return (
    <div className="flex flex-col gap-stack-lg">
      <div className="flex items-center justify-between gap-stack-sm">
        <h1 className="min-w-0 font-display text-headline-lg-mobile lg:text-headline-lg">
          Dashboard
        </h1>
        <NetworkStatus mainnet={isMainnet()} />
      </div>

      {fundsHeyPay && faucet.enabled && !faucet.claimed && (
        <FaucetCard amountXlm={faucet.amountXlm} quiet={Number(snapshot.totalPhp) > 0} />
      )}

      <div className="grid grid-cols-1 gap-stack-lg lg:grid-cols-3">
        <div className="min-w-0 lg:col-span-2">
          {own ? (
            <WalletsPanel
              paysWithOwn={paysWithOwn}
              heypay={snapshot}
              own={
                connected
                  ? {
                      address: connected,
                      holdings: ownSnapshot,
                    }
                  : null
              }
              canSwap={snapshot.tokens.some((t) => t.asset === "USDC")}
            />
          ) : (
            <HeroBalanceCard holdings={snapshot} />
          )}
        </div>
        <ScanQrphCard />

        {canSend && (
          <section
            aria-label="Send from HeyPay wallet"
            className="tonal-card flex flex-wrap items-center justify-between gap-stack-md rounded-xl px-stack-lg py-stack-md lg:col-span-3"
          >
            <div className="flex min-w-0 items-center gap-stack-md">
              <span
                aria-hidden
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-tint text-primary-ink"
              >
                <Icon name="send" />
              </span>
              <div className="min-w-0">
                <h2 className="font-display text-body-lg font-bold">Send crypto out</h2>
                <p className="text-body-sm text-on-surface-variant">
                  Move XLM or USDC from your HeyPay wallet to any Stellar address.
                </p>
              </div>
            </div>
            <Link
              href="/payer/send"
              className="inline-flex min-h-11 items-center gap-stack-sm rounded-full border-2 border-primary px-stack-lg py-2 font-display font-bold text-primary-ink hover:bg-primary/5"
            >
              Send
              <Icon name="arrow_forward" />
            </Link>
          </section>
        )}

        <div className="min-w-0 lg:col-span-3">
          <RecentPaymentsList payments={recent} hasBalance={activeTotalPhp > 0} />
        </div>
      </div>
    </div>
  );
}
