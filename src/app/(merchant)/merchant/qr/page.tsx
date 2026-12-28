import type { Metadata } from "next";
import QRCode from "qrcode";
import Link from "next/link";
import { requireRole } from "@/server/auth/sessions";
import { requireMerchant } from "@/server/merchant/service";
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

  const qrSvg = await QRCode.toString(merchant.qrphRaw, {
    type: "svg",
    margin: 1,
    errorCorrectionLevel: "M",
  });

  return <BusinessQrCard qrSvg={qrSvg} businessName={merchant.businessName} />;
}
