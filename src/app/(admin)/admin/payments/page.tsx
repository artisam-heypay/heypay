import type { Metadata } from "next";
import Link from "next/link";
import { listAdminPayments } from "@/server/admin/payments";
import { PaymentStatus } from "@/generated/prisma/client";
import { statusLabel } from "@/lib/payment-status";
import { PaymentRow } from "@/components/admin/PaymentRow";

export const metadata: Metadata = { title: "Admin payments" };
export const dynamic = "force-dynamic";

const FILTER_STATUSES: PaymentStatus[] = [
  "AUTHORIZED",
  "STELLAR_SUBMITTED",
  "STELLAR_CONFIRMED",
  "PAYOUT_SUBMITTED",
  "SETTLED",
  "REFUND_PENDING",
  "REFUNDED",
  "FAILED",
  "CANCELLED",
  "QUOTED",
];

export default async function AdminPaymentsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; cursor?: string }>;
}) {
  const sp = await searchParams;
  const heldOnly = sp.status === "ON_HOLD";
  const status =
    !heldOnly && sp.status && sp.status in PaymentStatus ? (sp.status as PaymentStatus) : undefined;
  const page = await listAdminPayments({ q: sp.q, status, heldOnly, cursor: sp.cursor, limit: 20 });

  return (
    <section aria-labelledby="admin-payments-heading">
      <h1
        id="admin-payments-heading"
        className="font-display text-headline-lg-mobile text-on-surface lg:text-headline-lg"
      >
        Payments
      </h1>

      <form
        className="mt-stack-lg flex flex-wrap gap-stack-sm"
        role="search"
        action="/admin/payments"
      >
        <input
          type="search"
          name="q"
          defaultValue={sp.q ?? ""}
          placeholder="Search reference / payer / merchant"
          aria-label="Search payments"
          className="min-h-11 min-w-52 flex-1 rounded-lg border border-outline bg-surface-container-lowest px-stack-md py-2 text-body-md placeholder:text-on-surface-variant"
        />
        <select
          name="status"
          defaultValue={sp.status ?? ""}
          aria-label="Filter by status"
          className="min-h-11 rounded-lg border border-outline bg-surface-container-lowest px-stack-md py-2 text-body-md text-on-surface"
        >
          <option value="">All statuses</option>
          <option value="ON_HOLD">On hold (needs review)</option>
          {FILTER_STATUSES.map((s) => (
            <option key={s} value={s}>
              {statusLabel(s)}
            </option>
          ))}
        </select>
        <button
          type="submit"
          className="inline-flex min-h-11 items-center rounded-lg bg-primary px-stack-lg py-2 font-display font-bold text-on-primary"
        >
          Filter
        </button>
        {(sp.q || sp.status) && (
          <Link
            href="/admin/payments"
            className="inline-flex min-h-11 items-center rounded-lg px-stack-md text-body-sm font-medium text-primary-ink hover:bg-primary/5"
          >
            Clear
          </Link>
        )}
      </form>

      <div className="mt-stack-lg tonal-card overflow-hidden rounded-lg">
        <div
          aria-hidden
          className="hidden bg-surface-container-low px-stack-md py-3 text-left text-label-md uppercase text-on-surface-variant md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,0.9fr)_minmax(0,1fr)_minmax(0,1.4fr)] md:items-center md:gap-stack-md"
        >
          <span>Reference &amp; started</span>
          <span>Payer → Merchant</span>
          <span>Amount</span>
          <span>Status</span>
          <span>Actions</span>
        </div>

        {page.items.length === 0 ? (
          <p className="px-stack-md py-stack-lg text-center text-body-md text-on-surface-variant">
            No payments found.
          </p>
        ) : (
          <ul className="divide-y divide-outline-variant">
            {page.items.map((p) => (
              <PaymentRow
                key={p.id}
                row={{
                  id: p.id,
                  reference: p.reference,
                  status: p.status,
                  payerUsername: p.payerUsername,
                  merchantName: p.merchantName,
                  amountPhp: p.amountPhp.toFixed(2),
                  asset: p.asset,
                  amountAsset: p.amountAsset.toFixed(7),
                  payoutRef: p.payoutRef,
                  failureReason: p.failureReason,
                  createdAt: p.createdAt.toISOString(),
                }}
              />
            ))}
          </ul>
        )}
      </div>

      {page.nextCursor ? (
        <div className="mt-stack-lg flex justify-end">
          <Link
            href={`/admin/payments?${new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), ...(sp.status ? { status: sp.status } : {}), cursor: page.nextCursor }).toString()}`}
            className="inline-flex min-h-11 items-center rounded-lg border border-outline px-stack-lg py-2 font-display text-body-md font-semibold text-primary-ink hover:bg-surface-container-high"
          >
            Next page
          </Link>
        </div>
      ) : null}
    </section>
  );
}
