import type { Metadata } from "next";
import Link from "next/link";
import { requireRole } from "@/server/auth/sessions";
import { listMerchantTransactions, requireMerchant } from "@/server/merchant/service";
import { SUPPORTED_BANKS } from "@/server/merchant/banks";
import { txQuerySchema } from "@/lib/schemas/merchant";
import { TransactionsTable } from "@/components/merchant/TransactionsTable";
import { TransactionFilters } from "@/components/merchant/TransactionFilters";
import { LiveRefresh } from "@/components/merchant/LiveRefresh";

export const metadata: Metadata = { title: "Transactions" };

export default async function MerchantTransactionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const user = await requireRole("MERCHANT");
  const merchant = await requireMerchant(user.id);
  const sp = await searchParams;
  const q = txQuerySchema.parse({
    status: sp.status,
    from: sp.from,
    to: sp.to,
    cursor: sp.cursor,
    limit: 25,
  });
  const page = await listMerchantTransactions(merchant.id, q);
  const bank = SUPPORTED_BANKS.find((b) => b.code === merchant.settlementBankCode);

  const baseParams = new URLSearchParams();
  if (sp.status) baseParams.set("status", sp.status);
  if (sp.from) baseParams.set("from", sp.from);
  if (sp.to) baseParams.set("to", sp.to);

  const nextParams = new URLSearchParams(baseParams);
  if (page.nextCursor) nextParams.set("cursor", page.nextCursor);

  const filtered = Boolean(sp.status || sp.from || sp.to);

  return (
    <div className="flex flex-col gap-stack-lg">
      <div className="flex flex-wrap items-center justify-between gap-stack-sm">
        <h1 className="font-display text-headline-lg-mobile lg:text-headline-lg">Transactions</h1>
        <LiveRefresh />
      </div>
      <TransactionFilters status={sp.status} from={sp.from} to={sp.to} />
      <TransactionsTable items={page.items} bankShort={bank?.short} filtered={filtered} />
      {(sp.cursor || page.nextCursor) && (
        <div className="flex flex-wrap items-center justify-center gap-stack-md">
          {sp.cursor && (
            <Link
              href={
                baseParams.toString()
                  ? `/merchant/transactions?${baseParams.toString()}`
                  : "/merchant/transactions"
              }
              className="inline-flex min-h-11 items-center rounded-full border-2 border-outline-variant px-stack-lg py-2 font-display text-body-md font-bold text-on-surface hover:bg-surface-container-high"
            >
              Back to newest
            </Link>
          )}
          {page.nextCursor && (
            <Link
              href={`/merchant/transactions?${nextParams.toString()}`}
              className="inline-flex min-h-11 items-center rounded-full border-2 border-primary px-stack-lg py-2 font-display text-body-md font-bold text-primary-ink hover:bg-primary/5"
            >
              Next page
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
