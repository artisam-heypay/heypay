import Link from "next/link";
import { requireRole } from "@/server/auth/sessions";
import {
  requireMerchant,
  getMerchantEarnings,
  listMerchantTransactions,
  parseEarningsRange,
  serializeMerchant,
} from "@/server/merchant/service";
import { EarningsCards } from "@/components/merchant/EarningsCards";
import { EarningsChart } from "@/components/merchant/EarningsChart";
import { RangeFilter } from "@/components/merchant/RangeFilter";
import { TransactionsTable } from "@/components/merchant/TransactionsTable";
import { BusinessSummaryCard } from "@/components/merchant/BusinessSummaryCard";
import { LiveQrCard } from "@/components/merchant/LiveQrCard";
import { SUPPORTED_BANKS } from "@/server/merchant/banks";
import { SUPPORT_HREF } from "@/lib/support";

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
  const bank = SUPPORTED_BANKS.find((b) => b.code === merchant.settlementBankCode);
  const statusLabel = isLive ? "Live" : merchant.status.replace(/_/g, " ").toLowerCase();

  return (
    <div className="flex flex-col gap-stack-lg">
      <div className="flex items-center gap-stack-md">
        <h1 className="font-display text-headline-lg-mobile lg:text-headline-lg">Dashboard</h1>
        <span
          className={`inline-flex items-center gap-stack-sm rounded-full px-stack-md py-1 text-label-md uppercase ${
            isLive
              ? "bg-primary-container text-on-primary-container"
              : "bg-surface-container-high text-on-surface-variant"
          }`}
        >
          <span
            className={`h-2 w-2 rounded-full ${isLive ? "bg-primary" : "bg-outline"}`}
            aria-hidden
          />
          {statusLabel}
        </span>
      </div>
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
            <Link
              href="/merchant/transactions"
              className="-my-3 inline-flex min-h-11 items-center text-body-sm text-primary"
            >
              View all
            </Link>
          </div>
          <TransactionsTable items={txPage.items} />
        </section>
        <div className="flex flex-col gap-stack-lg">
          <BusinessSummaryCard merchant={serializeMerchant(merchant)} />
          <div className="tonal-card flex flex-col gap-stack-sm rounded-xl p-stack-lg">
            <div className="flex items-center gap-stack-md">
              <span className="material-symbols-outlined text-primary">support_agent</span>
              <p className="font-display text-headline-md">Need help?</p>
            </div>
            <p className="text-body-sm text-on-surface-variant">
              Our team is here for settlement or QR questions.
            </p>
            <a
              href={SUPPORT_HREF}
              className="inline-flex min-h-11 items-center self-start text-body-sm font-medium text-primary"
            >
              Contact support
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
