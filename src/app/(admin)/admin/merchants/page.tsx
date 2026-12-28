import type { Metadata } from "next";
import Link from "next/link";
import { listAdminMerchants } from "@/server/admin/merchants";
import { MerchantStatus } from "@/generated/prisma/client";
import { MerchantStatusControl } from "@/components/admin/MerchantStatusControl";

export const metadata: Metadata = { title: "Admin merchants" };
export const dynamic = "force-dynamic";

const MERCHANT_STATUS_LABELS: Record<MerchantStatus, string> = {
  ACTIVE: "Active",
  PENDING_REVIEW: "Pending review",
  DRAFT: "Draft",
  SUSPENDED: "Suspended",
};

export default async function AdminMerchantsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; cursor?: string }>;
}) {
  const sp = await searchParams;
  const status =
    sp.status && sp.status in MerchantStatus ? (sp.status as MerchantStatus) : undefined;
  const page = await listAdminMerchants({ q: sp.q, status, cursor: sp.cursor, limit: 20 });

  return (
    <section aria-labelledby="admin-merchants-heading">
      <h1
        id="admin-merchants-heading"
        className="font-display text-headline-lg-mobile text-on-surface lg:text-headline-lg"
      >
        Merchants
      </h1>

      <form
        className="mt-stack-lg flex flex-wrap gap-stack-sm"
        role="search"
        action="/admin/merchants"
      >
        <input
          type="search"
          name="q"
          defaultValue={sp.q ?? ""}
          placeholder="Search business name"
          aria-label="Search merchants"
          className="min-h-11 min-w-52 flex-1 rounded-lg border border-outline bg-surface-container-lowest px-stack-md py-2 text-body-md placeholder:text-on-surface-variant"
        />
        <select
          name="status"
          defaultValue={sp.status ?? ""}
          aria-label="Filter by status"
          className="min-h-11 rounded-lg border border-outline bg-surface-container-lowest px-stack-md py-2 text-body-md text-on-surface"
        >
          <option value="">All statuses</option>
          {Object.values(MerchantStatus).map((s) => (
            <option key={s} value={s}>
              {MERCHANT_STATUS_LABELS[s]}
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
            href="/admin/merchants"
            className="inline-flex min-h-11 items-center rounded-lg px-stack-md text-body-sm font-medium text-primary-ink hover:bg-primary/5"
          >
            Clear
          </Link>
        )}
      </form>

      <div className="mt-stack-lg tonal-card overflow-hidden rounded-lg">
        <div
          aria-hidden
          className="hidden bg-surface-container-low px-stack-md py-3 text-left text-label-md uppercase text-on-surface-variant md:grid md:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.3fr)] md:items-center md:gap-stack-md"
        >
          <span>Business</span>
          <span>Owner</span>
          <span>QR code pays</span>
          <span>Settlement</span>
          <span>Status &amp; actions</span>
        </div>

        {page.items.length === 0 ? (
          <p className="px-stack-md py-stack-lg text-center text-body-md text-on-surface-variant">
            No merchants found.
          </p>
        ) : (
          <ul className="divide-y divide-outline-variant">
            {page.items.map((m) => {
              const hasBank = Boolean(m.settlementBankName && m.accountNumberLast4);
              const hasQr = Boolean(m.qrphMerchantName || m.qrphMerchantCity);
              const canActivate = m.status !== "DRAFT" || (hasBank && hasQr);

              return (
                <li
                  key={m.id}
                  className="flex flex-col gap-stack-sm px-stack-md py-stack-md md:grid md:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.3fr)] md:items-center md:gap-stack-md"
                >
                  <div className="min-w-0">
                    <p className="font-display text-body-md font-medium text-on-surface">
                      {m.businessName}
                    </p>
                    <p className="text-body-sm text-on-surface-variant md:hidden">
                      Owner: {m.username}
                    </p>
                  </div>
                  <p className="hidden text-body-md text-on-surface-variant md:block">
                    {m.username}
                  </p>
                  <p className="text-body-sm text-on-surface-variant md:text-body-md">
                    {[m.qrphMerchantName, m.qrphMerchantCity].filter(Boolean).join(", ") ||
                      "No QR linked"}
                  </p>
                  <div className="font-mono text-mono-data text-on-surface-variant">
                    {hasBank ? (
                      <>
                        {m.accountName && <span className="block">{m.accountName}</span>}
                        <span>
                          {m.settlementBankName} •••• {m.accountNumberLast4}
                        </span>
                      </>
                    ) : (
                      <span className="font-body text-body-sm text-on-surface-variant">
                        Not set up yet
                      </span>
                    )}
                  </div>
                  <MerchantStatusControl
                    id={m.id}
                    businessName={m.businessName}
                    status={m.status}
                    canActivate={canActivate}
                    seenAt={m.updatedAt.toISOString()}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {page.nextCursor ? (
        <div className="mt-stack-lg flex justify-end">
          <Link
            href={`/admin/merchants?${new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), ...(sp.status ? { status: sp.status } : {}), cursor: page.nextCursor }).toString()}`}
            className="inline-flex min-h-11 items-center rounded-lg border border-outline px-stack-lg py-2 font-display text-body-md font-semibold text-primary-ink hover:bg-surface-container-high"
          >
            Next page
          </Link>
        </div>
      ) : null}
    </section>
  );
}
