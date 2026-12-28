import Link from "next/link";
import { Card, Icon } from "@/components/ui";

export function MerchantNotRegistered({ onScanAgain }: { onScanAgain?: () => void }) {
  return (
    <Card className="flex flex-col items-center gap-stack-md text-center">
      <Icon name="error" className="text-5xl text-error" />
      <h1 className="font-display text-headline-md">Merchant not registered</h1>
      <p className="text-body-md text-on-surface-variant">
        This shop can&apos;t take HeyPay right now. Nothing was charged — please pay another way.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-stack-md">
        <button
          type="button"
          onClick={onScanAgain}
          className="inline-flex min-h-11 items-center gap-stack-sm rounded-full border-2 border-primary px-stack-lg py-3 font-display font-bold text-primary-ink hover:bg-primary/5"
        >
          Scan again
        </button>
        <Link
          href="/payer/dashboard"
          className="inline-flex min-h-11 items-center rounded-lg px-stack-sm text-body-md font-medium text-primary-ink"
        >
          Back to dashboard
        </Link>
      </div>
    </Card>
  );
}
