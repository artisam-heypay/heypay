import Link from "next/link";
import { Icon } from "@/components/ui";
import type { MerchantDto } from "@/server/merchant/service";

export function BusinessSummaryCard({
  merchant,
  qrSvg,
}: {
  merchant: MerchantDto;
  /** The shop's code, drawn; null until there is one to share. */
  qrSvg: string | null;
}) {
  const hasBank = Boolean(merchant.settlementBankName && merchant.accountNumberLast4);
  const canShareQr = merchant.status === "ACTIVE" && Boolean(merchant.qrphRaw);

  return (
    <section
      aria-labelledby="payout-account-heading"
      className="tonal-card flex flex-1 flex-col gap-stack-md rounded-xl p-stack-lg"
    >
      <div>
        <h2
          id="payout-account-heading"
          className="text-body-md font-medium text-on-surface-variant"
        >
          Paid into
        </h2>
        {hasBank ? (
          <p className="mt-1 font-display text-body-lg font-bold">
            {merchant.settlementBankName}
            <span className="block font-body text-body-md font-medium tabular-nums text-on-surface-variant">
              •••• {merchant.accountNumberLast4}
            </span>
          </p>
        ) : (
          <p className="mt-1 text-body-md">No payout account yet</p>
        )}
      </div>
      {canShareQr && qrSvg && (
        <div
          role="img"
          aria-label={`Payment code for ${merchant.businessName}`}
          className="mx-auto my-auto w-full max-w-40 [&_svg]:h-auto [&_svg]:w-full"
          dangerouslySetInnerHTML={{ __html: qrSvg }}
        />
      )}
      {canShareQr ? (
        <Link
          href="/merchant/qr"
          className="inline-flex min-h-11 items-center justify-center gap-stack-sm rounded-full border-2 border-primary px-stack-md py-stack-sm font-display text-body-md font-bold text-primary-ink hover:bg-primary/5"
        >
          <Icon name="qr_code_2" className="text-xl" />
          View &amp; share QR
        </Link>
      ) : !merchant.qrphRaw ? (
        <Link
          href="/merchant/onboarding"
          className="inline-flex min-h-11 items-center justify-center gap-stack-sm rounded-full border-2 border-primary px-stack-md py-stack-sm font-display text-body-md font-bold text-primary-ink hover:bg-primary/5"
        >
          <Icon name="qr_code_2" className="text-xl" />
          Link your QR
        </Link>
      ) : (
        <p className="text-body-sm text-on-surface-variant">
          Your QR will be ready to share once your shop is active.
        </p>
      )}
    </section>
  );
}
