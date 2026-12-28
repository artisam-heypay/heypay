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
import { shopQrSvg } from "@/server/merchant/qr-svg";
import { Icon } from "@/components/ui";
import { EarningsPanel } from "@/components/merchant/EarningsPanel";
import { PendingPayoutsCard } from "@/components/merchant/PendingPayoutsCard";
import { TransactionsTable } from "@/components/merchant/TransactionsTable";
import { BusinessSummaryCard } from "@/components/merchant/BusinessSummaryCard";
import { LiveQrCard } from "@/components/merchant/LiveQrCard";
import { LiveRefresh } from "@/components/merchant/LiveRefresh";
import type { MerchantStatus } from "@/generated/prisma/client";
import { SUPPORTED_BANKS } from "@/server/merchant/banks";
import { SUPPORT_HREF } from "@/lib/support";

export const metadata: Metadata = { title: "Dashboard" };

const STATUS_LABEL: Record<MerchantStatus, string> = {
  DRAFT: "Setup not finished",
  PENDING_REVIEW: "In review",
  ACTIVE: "Live",
  SUSPENDED: "Suspended",
};

export default async function MerchantDashboard({
  searchParams,
}: {
  searchParams: Promise<{ range?: string }>;
}) {
  const user = await requireRole("MERCHANT");
  const merchant = await requireMerchant(user.id);
  const range = parseEarningsRange((await searchParams).range);
  const [earnings, txPage, qrSvg] = await Promise.all([
    getMerchantEarnings(merchant.id, range),
    listMerchantTransactions(merchant.id, { limit: 8 }),
    merchant.qrphRaw ? shopQrSvg(merchant.qrphRaw) : null,
  ]);

  const isLive = merchant.status === "ACTIVE";
  const isPendingReview = merchant.status === "PENDING_REVIEW";
  const isSuspended = merchant.status === "SUSPENDED";
  const bank = SUPPORTED_BANKS.find((b) => b.code === merchant.settlementBankCode);
  const statusLabel = STATUS_LABEL[merchant.status];

  return (
    <div className="flex flex-col gap-stack-lg">
      <div className="flex flex-wrap items-center justify-between gap-stack-sm">
        <div className="flex items-center gap-stack-md">
          <h1 className="font-display text-headline-lg-mobile lg:text-headline-lg">Dashboard</h1>
          <span
            className={`inline-flex items-center gap-stack-sm whitespace-nowrap rounded-full px-stack-md py-1 text-label-md ${
              isLive
                ? "bg-gain-container text-gain"
                : isPendingReview
                  ? "bg-tint text-primary-ink"
                  : isSuspended
                    ? "bg-error/10 text-error"
                    : "bg-surface-container-high text-on-surface-variant"
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                isLive
                  ? "bg-gain"
                  : isPendingReview
                    ? "bg-tertiary"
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
          className="flex items-start gap-stack-md rounded-xl border border-primary/40 bg-tint p-stack-lg"
        >
          <Icon name="schedule" className="shrink-0 text-2xl text-primary-ink" />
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
      <div className="grid grid-cols-1 gap-stack-lg lg:grid-cols-3">
        <div className="min-w-0 lg:col-span-2">
          <EarningsPanel earnings={earnings} />
        </div>
        <div className="flex flex-col gap-stack-lg">
          <PendingPayoutsCard
            pendingPhp={earnings.pendingPhp}
            pendingCount={earnings.pendingCount}
          />
          <BusinessSummaryCard merchant={serializeMerchant(merchant)} qrSvg={qrSvg} />
        </div>
      </div>
      <section aria-labelledby="recent-heading">
        <div className="mb-stack-md flex items-center justify-between">
          <h2 id="recent-heading" className="font-display text-headline-md">
            Recent transactions
          </h2>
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
      <p className="text-body-sm text-on-surface-variant">
        Question about a payout or your QR?{" "}
        <a
          href={SUPPORT_HREF}
          className="inline-flex min-h-11 items-center font-medium text-primary-ink underline underline-offset-4"
        >
          Contact support
        </a>
      </p>
    </div>
  );
}
