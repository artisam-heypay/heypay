import type { Metadata } from "next";
import Link from "next/link";
import { getOverview } from "@/server/admin/overview";
import { displayAssetTotal, displayPhp } from "@/lib/money";
import { formatDayTime } from "@/lib/dates";
import { bankRefusedPayout, MANUAL_REVIEW_FAILURE_PREFIX } from "@/lib/payment-status";
import { Icon, StatusBadge } from "@/components/ui";
import { StatCard } from "@/components/admin/StatCard";

export const metadata: Metadata = { title: "Admin overview" };
export const dynamic = "force-dynamic";

function ReasonText({ reason }: { reason: string | null }) {
  if (!reason) return <span>—</span>;
  if (bankRefusedPayout(reason)) {
    return (
      <span>
        <span className="font-medium text-on-surface">
          The shop&apos;s bank refused the transfer
        </span>
        <span className="block font-mono text-xs text-on-surface-variant">{reason}</span>
      </span>
    );
  }
  return <span>{reason}</span>;
}

function formatPendingDuration(since: Date): string {
  const mins = Math.max(1, Math.floor((Date.now() - since.getTime()) / 60_000));
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
}

export default async function AdminOverviewPage() {
  const o = await getOverview();
  const hasAttention =
    o.heldPayments.length > 0 || o.stuckPayouts.length > 0 || o.counts.pendingReviewMerchants > 0;

  return (
    <section aria-labelledby="admin-overview-heading" className="flex flex-col gap-stack-lg">
      <h1
        id="admin-overview-heading"
        className="font-display text-headline-lg-mobile text-on-surface lg:text-headline-lg"
      >
        System Overview
      </h1>

      <div className="grid grid-cols-1 gap-stack-lg sm:grid-cols-3">
        <StatCard
          label="Users"
          value={o.counts.users.toLocaleString()}
          sub={`${o.counts.payers} payers`}
        />
        <StatCard
          label="Merchants"
          value={o.counts.merchants.toLocaleString()}
          sub={`${o.counts.activeMerchants} active${o.counts.pendingReviewMerchants > 0 ? ` · ${o.counts.pendingReviewMerchants} pending review` : ""}`}
        />
        <StatCard
          label="Payments"
          value={o.counts.payments.toLocaleString()}
          sub={`${o.counts.settledPayments} settled · ${o.counts.failedPayments} failed`}
        />
      </div>

      <div className="grid grid-cols-1 gap-stack-lg sm:grid-cols-2">
        <StatCard
          label="Settled Volume (XLM)"
          value={displayAssetTotal(o.volume.totalXlm, "XLM")}
        />
        <StatCard label="Settled Volume (PHP)" value={displayPhp(o.volume.totalPhpSettled)} />
      </div>

      {hasAttention && (
        <div className="tonal-card flex flex-col gap-stack-md rounded-lg border border-error/25 p-stack-lg">
          <div className="flex flex-wrap items-center justify-between gap-stack-sm">
            <h2 className="font-display text-headline-md text-on-surface">Needs attention</h2>
            {o.counts.pendingReviewMerchants > 0 && (
              <Link
                href="/admin/merchants?status=PENDING_REVIEW"
                className="inline-flex min-h-11 items-center gap-1 rounded-full bg-tint px-stack-md py-1.5 font-display text-body-sm font-bold text-primary-ink hover:bg-primary-container"
              >
                <Icon name="storefront" className="text-lg" />
                {o.counts.pendingReviewMerchants}{" "}
                {o.counts.pendingReviewMerchants === 1 ? "shop" : "shops"} waiting for approval
              </Link>
            )}
          </div>

          {o.stuckPayouts.length > 0 && (
            <ul className="divide-y divide-outline-variant">
              {o.stuckPayouts.map((s) => (
                <li
                  key={s.id}
                  className="flex flex-wrap items-center justify-between gap-stack-md py-stack-sm"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-stack-sm">
                      <Link
                        href={`/admin/payments?q=${encodeURIComponent(s.reference)}`}
                        className="font-mono text-mono-data font-bold text-primary-ink hover:underline"
                      >
                        {s.reference}
                      </Link>
                      <span className="text-body-sm font-semibold text-error">
                        Pending {formatPendingDuration(s.pendingSince)}
                      </span>
                      <span className="text-body-sm text-on-surface-variant">
                        {formatDayTime(s.createdAt)}
                      </span>
                    </div>
                    <p className="text-body-md text-on-surface">{s.merchantName}</p>
                    <p className="text-body-sm text-error">
                      Transfer <span className="font-mono">{s.payoutRef}</span> has been pending
                      over 20 minutes. Contact PayMongo support with this ID — do not refund or
                      resend while pending.
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-stack-md">
                    <span className="font-mono text-mono-data font-semibold tabular-nums text-on-surface">
                      {displayPhp(s.amountPhp)}
                    </span>
                    <Link
                      href={`/admin/payments?q=${encodeURIComponent(s.reference)}`}
                      className="inline-flex min-h-11 items-center rounded-lg border border-outline px-stack-md py-2 font-display text-body-sm font-semibold text-on-surface hover:bg-surface-container-high"
                    >
                      Inspect
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {o.heldPayments.length > 0 && (
            <ul className="divide-y divide-outline-variant">
              {o.heldPayments.map((h) => (
                <li
                  key={h.id}
                  className="flex flex-wrap items-center justify-between gap-stack-md py-stack-sm"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-stack-sm">
                      <Link
                        href={`/admin/payments?q=${encodeURIComponent(h.reference)}`}
                        className="font-mono text-mono-data font-bold text-primary-ink hover:underline"
                      >
                        {h.reference}
                      </Link>
                      <span className="text-body-sm text-on-surface-variant">
                        {formatDayTime(h.createdAt)}
                      </span>
                    </div>
                    <p className="text-body-md text-on-surface">{h.merchantName}</p>
                    <p className="text-body-sm text-error">
                      On hold:{" "}
                      {h.failureReason
                        ?.slice(MANUAL_REVIEW_FAILURE_PREFIX.length)
                        .replace(/_/g, " ")}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-stack-md">
                    <span className="font-mono text-mono-data font-semibold tabular-nums text-on-surface">
                      {displayPhp(h.amountPhp)}
                    </span>
                    <Link
                      href={`/admin/payments?q=${encodeURIComponent(h.reference)}`}
                      className="inline-flex min-h-11 items-center rounded-lg border border-outline px-stack-md py-2 font-display text-body-sm font-semibold text-on-surface hover:bg-surface-container-high"
                    >
                      Review
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="tonal-card rounded-lg p-stack-lg">
        <h2 className="font-display text-headline-md text-on-surface">Recent Failures</h2>
        {o.recentFailures.length === 0 ? (
          <p className="mt-stack-md text-body-md text-on-surface-variant">No failed payments.</p>
        ) : (
          <div className="mt-stack-md">
            <div
              aria-hidden
              className="hidden bg-surface-container-low px-stack-md py-3 text-left text-label-md text-on-surface-variant md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,0.7fr)_minmax(0,1.5fr)_8.5rem] md:items-center md:gap-stack-md"
            >
              <span>Reference</span>
              <span>Merchant</span>
              <span>Amount</span>
              <span>Reason</span>
              <span>Status</span>
            </div>
            <ul className="divide-y divide-outline-variant">
              {o.recentFailures.map((f) => (
                <li
                  key={f.id}
                  className="flex flex-col gap-1 py-stack-md md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,0.7fr)_minmax(0,1.5fr)_8.5rem] md:items-center md:gap-stack-md md:px-stack-md"
                >
                  <div className="flex items-center justify-between gap-stack-sm md:block">
                    <Link
                      href={`/admin/payments?q=${encodeURIComponent(f.reference)}`}
                      className="whitespace-nowrap font-mono text-mono-data font-bold text-primary-ink hover:underline"
                    >
                      {f.reference}
                    </Link>
                    <span className="whitespace-nowrap font-mono text-mono-data font-semibold tabular-nums text-on-surface md:hidden">
                      {displayPhp(f.amountPhp)}
                    </span>
                  </div>
                  <p className="text-body-md text-on-surface">{f.merchantName}</p>
                  <p className="hidden whitespace-nowrap font-mono text-mono-data tabular-nums text-on-surface md:block">
                    {displayPhp(f.amountPhp)}
                  </p>
                  <p className="text-body-sm text-on-surface-variant">
                    <ReasonText reason={f.failureReason} />
                  </p>
                  <div className="pt-1 md:pt-0">
                    <StatusBadge status={f.status} />
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
