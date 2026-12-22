import { requireRole } from "@/server/auth/sessions";
import { getMerchantForUserOrNull, serializeMerchant } from "@/server/merchant/service";
import { isMainnet } from "@/server/stellar/horizon";
import { OnboardingWizard } from "@/components/merchant/onboarding/OnboardingWizard";

export default async function OnboardingPage() {
  const user = await requireRole("MERCHANT");
  const merchant = await getMerchantForUserOrNull(user.id);
  return (
    <div className="mx-auto max-w-5xl">
      <OnboardingWizard
        testMode={!isMainnet()}
        initial={merchant ? serializeMerchant(merchant) : null}
      />
    </div>
  );
}
