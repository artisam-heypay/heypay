import Link from "next/link";
import { Icon } from "@/components/ui";
import type { MerchantDto } from "@/server/merchant/service";

export function BusinessSummaryCard({ merchant }: { merchant: MerchantDto }) {
  const hasBank = Boolean(merchant.settlementBankName && merchant.accountNumberLast4);
  const canShareQr = merchant.status === "ACTIVE" && Boolean(merchant.qrphRaw);

  return (
    <div className="tonal-card flex flex-col gap-stack-md rounded-xl p-stack-lg">
      <div className="flex items-center gap-stack-md">
        <Icon name="qr_code_2" filled className="text-primary" />
        <h2 className="font-display text-headline-md">Business QR &amp; settlement</h2>
      </div>
      <div className="rounded-lg bg-surface-container-low p-stack-md">
        <p className="text-label-md uppercase text-on-surface-variant">Settles to</p>
        {hasBank ? (
          <p className="font-mono text-mono-data text-on-surface">
            {merchant.settlementBankName} •••• {merchant.accountNumberLast4}
          </p>
        ) : (
          <p className="text-body-sm text-on-surface-variant">No payout account yet</p>
        )}
      </div>
      {canShareQr ? (
        <Link
          href="/merchant/qr"
          className="inline-flex min-h-11 items-center justify-center gap-stack-sm rounded-full border-2 border-primary px-stack-md py-stack-sm font-display text-body-md font-bold text-primary-ink hover:bg-primary/5"
        >
          View &amp; share QR
          <Icon name="arrow_forward" />
        </Link>
      ) : !merchant.qrphRaw ? (
        <Link
          href="/merchant/onboarding"
          className="inline-flex min-h-11 items-center justify-center gap-stack-sm rounded-full border-2 border-primary px-stack-md py-stack-sm font-display text-body-md font-bold text-primary-ink hover:bg-primary/5"
        >
          Link your QR
          <Icon name="arrow_forward" />
        </Link>
      ) : (
        <p className="text-body-sm text-on-surface-variant">
          Your QR will be ready to share once your shop is active.
        </p>
      )}
    </div>
  );
}
