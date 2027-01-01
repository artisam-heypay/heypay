import "server-only";
import { Role } from "@/generated/prisma/client";
import { requireRole } from "@/server/auth/sessions";
import { SideNav } from "@/components/payer/SideNav";
import { payerNavItems } from "@/components/payer/nav-items";
import { MobileTopBar } from "@/components/ui";
import { MobileNav } from "@/components/payer/MobileNav";
import { AnalyticsIdentify } from "@/components/analytics/PostHogProvider";
import { analyticsPerson } from "@/server/observability/analytics-person";
import { PaymentTrackerProvider } from "@/components/payer/PaymentTracker";
import { OwnWalletNameProvider } from "@/components/wallet/OwnWalletName";
import { sendsAvailable } from "@/server/payer/send";
import { swapsAvailable } from "@/server/payer/swap";
import { ownWalletName } from "@/server/wallet/lantern-frame";

export default async function PayerLayout({ children }: { children: React.ReactNode }) {
  const user = await requireRole(Role.PAYER); // throws forbidden() handled by proxy/error boundary
  const [person, walletName] = await Promise.all([analyticsPerson(user.id), ownWalletName()]);
  const swaps = swapsAvailable();
  const sends = sendsAvailable();
  const topBarRoutes = [
    ...payerNavItems(swaps).map((item) => item.href),
    ...(sends ? ["/payer/send"] : []),
  ];
  return (
    <div className="min-h-dvh bg-background text-on-background">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-surface-container-lowest focus:px-stack-md focus:py-2 focus:font-display focus:font-bold focus:text-primary-ink focus:shadow-lg"
      >
        Skip to content
      </a>
      <AnalyticsIdentify userId={user.id} role={user.role} username={user.username} {...person} />
      <SideNav username={user.username} swaps={swaps} sends={sends} />
      <MobileTopBar home="/payer/dashboard" on={topBarRoutes}>
        <span className="min-w-0 truncate text-body-sm text-on-surface-variant">
          {user.username}
        </span>
      </MobileTopBar>
      <main
        id="main-content"
        // A step marked data-full-bleed fills the window up to the menu.
        className="px-margin-mobile pb-24 pt-stack-lg has-[[data-full-bleed]]:px-0 has-[[data-full-bleed]]:pt-0 lg:ml-64 lg:px-margin-desktop lg:pb-margin-desktop lg:has-[[data-full-bleed]]:pb-0"
      >
        <div className="mx-auto w-full max-w-7xl has-[[data-full-bleed]]:max-w-none">
          <OwnWalletNameProvider name={walletName}>
            <PaymentTrackerProvider userId={user.id}>{children}</PaymentTrackerProvider>
          </OwnWalletNameProvider>
        </div>
      </main>
      <MobileNav swaps={swaps} />
    </div>
  );
}
