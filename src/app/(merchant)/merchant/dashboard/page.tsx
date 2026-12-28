import type { Metadata } from "next";
import Link from "next/link";
import { requireRole } from "@/server/auth/sessions";
import {
  requireMerchant,
  getMerchantEarnings,
  listMerchantTransactions,
  parseEarningsRange,
  serializeMerchant,
} from "@/server/merchant/service";
import { Icon } from "@/components/ui";
import { EarningsCards } from "@/components/merchant/EarningsCards";
import { EarningsChart } from "@/components/merchant/EarningsChart";
import { RangeFilter } from "@/components/merchant/RangeFilter";
import { TransactionsTable } from "@/components/merchant/TransactionsTable";
import { BusinessSummaryCard } from "@/components/merchant/BusinessSummaryCard";
import { LiveQrCard } from "@/components/merchant/LiveQrCard";
import { LiveRefresh } from "@/components/merchant/LiveRefresh";
import { SUPPORTED_BANKS } from "@/server/merchant/banks";
import { SUPPORT_HREF } from "@/lib/support";

export const metadata: Metadata = { title: "Dashboard" };

export default async function MerchantDashboard({
  searchParams,
}: {
  searchParams: Promise<{ range?: string }>;
}) {
  const user = await requireRole("MERCHANT");
  const merchant = await requireMerchant(user.id);
  const range = parseEarningsRange((await searchParams).range);
  const [earnings, txPage] = await Promise.all([
    getMerchantEarnings(merchant.id, range),
    listMerchantTransactions(merchant.id, { limit: 8 }),
  ]);

  const isLive = merchant.status === "ACTIVE";
  const isPendingReview = merchant.status === "PENDING_REVIEW";
  const isSuspended = merchant.status === "SUSPENDED";
  const bank = SUPPORTED_BANKS.find((b) => b.code === merchant.settlementBankCode);
  const statusLabel = isLive ? "Live" : merchant.status.replace(/_/g, " ").toLowerCase();

  return (
    <div className="flex flex-col gap-stack-lg">
      <div className="flex flex-wrap items-center justify-between gap-stack-sm">
        <div className="flex items-center gap-stack-md">
          <h1 className="font-display text-headline-lg-mobile lg:text-headline-lg">Dashboard</h1>
          <span
            className={`inline-flex items-center gap-stack-sm whitespace-nowrap rounded-full px-stack-md py-1 text-label-md uppercase ${
              isLive
                ? "bg-primary-container text-on-primary-container"
                : isPendingReview
                  ? "bg-secondary/10 text-secondary-ink"
                  : isSuspended
                    ? "bg-error/10 text-error"
                    : "bg-surface-container-high text-on-surface-variant"
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                isLive
                  ? "bg-primary"
                  : isPendingReview
                    ? "bg-secondary"
                    : isSuspended
                      ? "bg-error"
                      : "bg-outline"
              }`}
              aria-hidden
            />
            {statusLabel}
          </span>
        </div>
        <LiveRefresh />
      </div>

      {isPendingReview && (
        <div
          role="status"
          className="flex items-start gap-stack-md rounded-xl border border-secondary/30 bg-secondary-container/40 p-stack-lg"
        >
          <Icon name="schedule" className="shrink-0 text-2xl text-secondary-ink" />
          <div>
            <p className="font-display text-body-lg font-bold text-on-surface">
              Customers can&apos;t pay you yet
            </p>
            <p className="mt-1 text-body-sm text-on-surface-variant">
              We&apos;re reviewing your shop details and QR code. Once approved, customers can scan
              your QR and pay right away.
            </p>
          </div>
        </div>
      )}

      {isSuspended && (
        <div
          role="alert"
          className="flex flex-wrap items-start justify-between gap-stack-md rounded-xl border border-error/30 bg-error/10 p-stack-lg"
        >
          <div className="flex items-start gap-stack-md">
            <Icon name="error" className="shrink-0 text-2xl text-error" />
            <div>
              <p className="font-display text-body-lg font-bold text-error">
                Your shop can&apos;t take payments right now
              </p>
              <p className="mt-1 text-body-sm text-on-surface-variant">
                Your merchant account is suspended. Contact support to find out why and restore
                payments.
              </p>
            </div>
          </div>
          <a
            href={SUPPORT_HREF}
            className="inline-flex min-h-11 items-center gap-stack-sm rounded-full border-2 border-error px-stack-md py-2 font-display text-body-md font-bold text-error hover:bg-error/5"
          >
            Contact support
          </a>
        </div>
      )}

      {isLive && txPage.items.length === 0 && (
        <LiveQrCard payoutTo={bank ? `your ${bank.short} account` : "your account"} />
      )}
      <RangeFilter current={range} />
      <EarningsCards earnings={earnings} />
      <EarningsChart series={earnings.series} bucket={earnings.bucket} />
      <div className="grid grid-cols-1 gap-stack-lg lg:grid-cols-3">
        <section className="lg:col-span-2">
          <div className="mb-stack-md flex items-center justify-between">
            <h2 className="font-display text-headline-md">Recent transactions</h2>
            {txPage.items.length > 0 && (
              <Link
                href="/merchant/transactions"
                className="-my-3 inline-flex min-h-11 items-center rounded-lg text-body-sm font-medium text-primary-ink hover:underline"
              >
                View all
              </Link>
            )}
          </div>
          <TransactionsTable items={txPage.items} bankShort={bank?.short} />
        </section>
        <div className="flex flex-col gap-stack-lg">
          <BusinessSummaryCard merchant={serializeMerchant(merchant)} />
          <div className="tonal-card flex flex-col gap-stack-sm rounded-xl p-stack-lg">
            <div className="flex items-center gap-stack-md">
              <Icon name="support_agent" className="text-primary" />
              <h2 className="font-display text-headline-md">Need help?</h2>
            </div>
            <p className="text-body-sm text-on-surface-variant">
              Our team is here for settlement or QR questions.
            </p>
            <a
              href={SUPPORT_HREF}
              className="inline-flex min-h-11 items-center self-start rounded-lg text-body-sm font-medium text-primary-ink hover:underline"
            >
              Contact support
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
