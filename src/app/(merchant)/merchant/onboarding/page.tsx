import type { Metadata } from "next";
import { requireRole } from "@/server/auth/sessions";
import { getMerchantForUserOrNull, serializeMerchant } from "@/server/merchant/service";
import { merchantReviewGate } from "@/server/merchant/review";
import { isMainnet } from "@/server/stellar/horizon";
import { OnboardingWizard } from "@/components/merchant/onboarding/OnboardingWizard";

export const metadata: Metadata = { title: "Shop setup" };

export default async function OnboardingPage({
  searchParams,
}: {
  searchParams: Promise<{ step?: string }>;
}) {
  const user = await requireRole("MERCHANT");
  const [merchant, sp] = await Promise.all([getMerchantForUserOrNull(user.id), searchParams]);
  const requested = Number(sp.step);
  const initialStep =
    requested >= 1 && requested <= 4
      ? requested
      : !merchant
        ? 1
        : !merchant.accountNumberLast4
          ? 2
          : !merchant.qrphRaw
            ? 3
            : 1;

  return (
    <div className="mx-auto max-w-5xl">
      <OnboardingWizard
        testMode={!isMainnet()}
        requiresApproval={merchantReviewGate()}
        initialStep={initialStep}
        initial={merchant ? serializeMerchant(merchant) : null}
      />
    </div>
  );
}
