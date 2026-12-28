import Link from "next/link";
import { StatusBadge } from "@/components/ui";
import { formatDayTime } from "@/lib/dates";
import { displayPhp, type Decimal } from "@/lib/money";
import { NEVER_PAID } from "@/lib/payment-status";
import type { PaymentStatus } from "@/generated/prisma/client";
import { NOT_PAID_HEADING } from "./ProcessingOverlay";

/**
 * Stands in for the confirm screen once the payment is past its quote. A payer
 * who comes back to it (the Back button, a second tab) sees where the payment is,
 * not a second Pay button for something they already paid.
 */
export function PaymentDecided({
  status,
  name,
  amountPhp,
  createdAt,
}: {
  status: PaymentStatus;
  name: string;
  amountPhp: Decimal;
  createdAt: Date;
}) {
  const heading =
    status === "SETTLED" ? "Already paid" : (NOT_PAID_HEADING[status] ?? "Payment in progress");
  return (
    <div className="mx-auto flex max-w-lg flex-col items-start gap-stack-md">
      <h1 className="font-display text-headline-lg-mobile lg:text-headline-lg">{heading}</h1>
      <div>
        <p className="font-display text-headline-md">
          {displayPhp(amountPhp)} to {name}
        </p>
        <p className="text-body-sm text-on-surface-variant">{formatDayTime(createdAt)}</p>
      </div>
      <StatusBadge status={status} />
      <div className="mt-stack-md flex flex-wrap gap-stack-md">
        {!NEVER_PAID.includes(status) && (
          <Link
            href="/payer/transactions"
            className="inline-flex min-h-11 items-center rounded-full bg-primary px-stack-lg py-3 font-display font-bold text-on-primary"
          >
            See it in History
          </Link>
        )}
        <Link
          href="/payer/scan"
          className="inline-flex min-h-11 items-center rounded-full border-2 border-primary px-stack-lg py-3 font-display font-bold text-primary-ink hover:bg-primary/5"
        >
          New payment
        </Link>
      </div>
    </div>
  );
}
