import Link from "next/link";
import { Card, Icon, MoneyAmount, StatusBadge } from "@/components/ui";
import type { RecentPayment } from "@/server/payer/data";
import { formatDayTime } from "@/lib/dates";
import { displayPhp } from "@/lib/money";
import { statusLabel } from "@/lib/payment-status";
import { PaymentDetailButton } from "./PaymentDetailButton";

export function RecentPaymentsList({
  payments,
  hasBalance = true,
}: {
  payments: RecentPayment[];
  /** False for a brand-new payer at ₱0 so the empty state guides them to add money first. */
  hasBalance?: boolean;
}) {
  return (
    <Card>
      <div className="flex items-center justify-between">
        <h2 className="font-display text-headline-md">Recent Payments</h2>
        {payments.length > 0 && (
          <Link
            href="/payer/transactions"
            className="-my-3 inline-flex min-h-11 items-center rounded-lg text-body-sm font-medium text-primary-ink hover:underline"
          >
            View all
          </Link>
        )}
      </div>

      {payments.length === 0 ? (
        <div className="flex flex-col items-center gap-stack-md py-stack-lg text-center">
          <Icon name="history" className="text-4xl text-on-surface-variant" />
          <p className="text-body-md text-on-surface-variant">
            {hasBalance ? "No payments yet" : "Add money to your wallet before your first payment"}
          </p>
          {!hasBalance && (
            <Link
              href="/payer/prefund"
              className="inline-flex min-h-11 items-center gap-stack-sm rounded-full bg-primary px-stack-lg py-3 font-display font-bold text-on-primary"
            >
              Add money
              <Icon name="add_circle" />
            </Link>
          )}
        </div>
      ) : (
        <ul className="mt-stack-md divide-y divide-outline-variant">
          {payments.map((p) => {
            const when = formatDayTime(p.createdAt);
            return (
              <li key={p.id}>
                <PaymentDetailButton
                  paymentId={p.id}
                  label={`${displayPhp(p.amountPhp)} to ${p.merchantName}, ${statusLabel(p.status)}, ${when}, view details`}
                  className="flex min-h-11 w-full items-center justify-between gap-stack-md py-stack-md text-left hover:bg-surface-container-high"
                >
                  <div className="min-w-0">
                    <p className="line-clamp-2 font-display text-body-md">{p.merchantName}</p>
                    <p className="text-body-sm text-on-surface-variant">
                      {p.merchantCity ? `${p.merchantCity} · ` : ""}
                      {when}
                    </p>
                    <div className="mt-1">
                      <StatusBadge status={p.status} />
                    </div>
                  </div>
                  <MoneyAmount
                    xlm={p.amountAsset}
                    asset={p.asset}
                    php={p.amountPhp}
                    size="row"
                    phpPrefix=""
                    short
                  />
                </PaymentDetailButton>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
