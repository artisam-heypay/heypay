import type { Metadata } from "next";
import Link from "next/link";
import { requireRole } from "@/server/auth/sessions";
import { shopQrSvg } from "@/server/merchant/qr-svg";
import { requireMerchant } from "@/server/merchant/service";
import { SUPPORTED_BANKS } from "@/server/merchant/banks";
import { shopPlace } from "@/lib/payee";
import { BusinessQrCard } from "@/components/merchant/BusinessQrCard";

export const metadata: Metadata = { title: "My QR" };

export default async function MerchantQrPage() {
  const user = await requireRole("MERCHANT");
  const merchant = await requireMerchant(user.id);

  if (!merchant.qrphRaw) {
    return (
      <div className="tonal-card mx-auto max-w-lg rounded-xl p-margin-desktop text-center">
        <p className="font-display text-headline-md">No QRPH linked yet</p>
        <Link
          href="/merchant/onboarding"
          className="mt-stack-md inline-flex min-h-11 items-center font-medium text-primary-ink underline"
        >
          Link your QRPH
        </Link>
      </div>
    );
  }

  const qrSvg = await shopQrSvg(merchant.qrphRaw);

  const bank = SUPPORTED_BANKS.find((b) => b.code === merchant.settlementBankCode);

  return (
    <BusinessQrCard
      qrSvg={qrSvg}
      businessName={merchant.businessName}
      place={shopPlace(merchant)}
      logoKey={merchant.logoKey}
      isLive={merchant.status === "ACTIVE"}
      payout={
        merchant.accountNumberLast4
          ? {
              bank: bank?.short ?? merchant.settlementBankName,
              last4: merchant.accountNumberLast4,
            }
          : null
      }
    />
  );
}
