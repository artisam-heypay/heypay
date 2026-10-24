import { requireRole } from "@/server/auth/sessions";
import { getMerchantForUserOrNull, merchantSetupState } from "@/server/merchant/service";
import { SideNav } from "@/components/merchant/SideNav";
import { MERCHANT_NAV } from "@/components/merchant/nav-items";
import { MobileTopBar } from "@/components/ui";
import { MobileNav } from "@/components/merchant/MobileNav";
import { SetupBanner } from "@/components/merchant/SetupBanner";
import { AnalyticsIdentify } from "@/components/analytics/PostHogProvider";
import { analyticsPerson } from "@/server/observability/analytics-person";

export default async function MerchantLayout({ children }: { children: React.ReactNode }) {
  const user = await requireRole("MERCHANT");
  const [merchant, person] = await Promise.all([
    getMerchantForUserOrNull(user.id),
    analyticsPerson(user.id),
  ]);
  const setup = merchant
    ? merchantSetupState(merchant)
    : { hasBusiness: false, hasSettlement: false, hasQrph: false, isComplete: false };

  return (
    <div className="min-h-screen bg-background text-on-background">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-surface-container-lowest focus:px-stack-md focus:py-2 focus:font-display focus:font-bold focus:text-primary-ink focus:shadow-lg"
      >
        Skip to content
      </a>
      <AnalyticsIdentify userId={user.id} role={user.role} username={user.username} {...person} />
      <SideNav
        businessName={merchant?.businessName || "Your business"}
        logoKey={merchant?.logoKey}
      />
      <MobileTopBar home="/merchant/dashboard" on={MERCHANT_NAV.map((item) => item.href)} />
      <main
        id="main-content"
        // A page marked data-full-bleed fills the window up to the menu.
        className="group/main px-margin-mobile pb-24 pt-stack-lg has-[[data-full-bleed]]:px-0 has-[[data-full-bleed]]:pb-16 has-[[data-full-bleed]]:pt-0 lg:ml-64 lg:px-margin-desktop lg:pb-stack-lg lg:has-[[data-full-bleed]]:pb-0"
      >
        <div className="mx-auto max-w-7xl has-[[data-full-bleed]]:max-w-none">
          <SetupBanner setup={setup} merchantStatus={merchant?.status} />
          {children}
        </div>
      </main>
      <MobileNav />
    </div>
  );
}
