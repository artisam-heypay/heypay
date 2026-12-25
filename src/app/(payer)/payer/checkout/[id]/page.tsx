import Link from "next/link";
import { notFound } from "next/navigation";
import { Role } from "@/generated/prisma/client";
import { displayPhp } from "@/lib/money";
import { requireRole } from "@/server/auth/sessions";
import { checkoutForPayer } from "@/server/merchant/checkouts";
import { pilotLimitsNote } from "@/server/payments/pilot-limits";
import { CheckoutPay } from "@/components/payer/CheckoutPay";

/** Where a store's payment link leads: the order, and a button to pay it. */
export default async function CheckoutPage({ params }: { params: Promise<{ id: string }> }) {
  await requireRole(Role.PAYER);
  const checkout = await checkoutForPayer((await params).id);
  if (!checkout) notFound();
  const pilotNote = pilotLimitsNote();

  return (
    <div className="mx-auto flex max-w-lg flex-col gap-stack-lg">
      <div>
        <h1 className="font-display text-headline-lg-mobile lg:text-headline-lg">Pay your order</h1>
        <p className="mt-stack-sm font-display text-headline-md">{checkout.merchantName}</p>
        {checkout.merchantCity && (
          <p className="text-body-sm text-on-surface-variant">{checkout.merchantCity}</p>
        )}
      </div>

      <dl className="tonal-card flex flex-col gap-stack-md rounded-xl p-stack-lg">
        <div className="flex items-baseline justify-between gap-stack-md">
          <dt className="text-body-md text-on-surface-variant">Order</dt>
          <dd className="min-w-0 break-words text-right text-body-md">{checkout.orderRef}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-stack-md">
          <dt className="text-body-md text-on-surface-variant">Amount</dt>
          <dd className="font-mono text-headline-md font-bold tabular-nums">
            {displayPhp(checkout.amountPhp)}
          </dd>
        </div>
      </dl>

      {checkout.refusal ? (
        <>
          <p role="status" className="text-body-md">
            {checkout.refusal}
          </p>
          <Link
            href="/payer/dashboard"
            className="inline-flex min-h-11 items-center self-start rounded-full border-2 border-primary px-stack-lg font-display font-bold text-primary"
          >
            Back to my dashboard
          </Link>
        </>
      ) : (
        <>
          <CheckoutPay
            checkoutId={checkout.id}
            merchantName={checkout.merchantName}
            amountPhp={checkout.amountPhp.toFixed(2)}
          />
          {pilotNote && <p className="text-body-sm text-on-surface-variant">{pilotNote}</p>}
        </>
      )}
    </div>
  );
}
