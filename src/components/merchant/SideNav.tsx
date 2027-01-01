"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LogoutButton } from "@/components/auth/LogoutButton";
import { BrandLockup, Icon, ShopLogo } from "@/components/ui";
import { SUPPORT_HREF } from "@/lib/support";
import { MERCHANT_NAV, isActive } from "./nav-items";

export function SideNav({
  businessName,
  logoKey,
}: {
  businessName: string;
  logoKey?: string | null;
}) {
  // Read in the browser: the layout around this does not render again when the
  // merchant moves between its pages.
  const pathname = usePathname();
  return (
    <aside className="fixed inset-y-0 left-0 hidden w-64 flex-col border-r border-outline-variant bg-surface-container-lowest p-stack-md py-stack-lg lg:flex">
      <Link
        href="/merchant/dashboard"
        className="mb-stack-lg inline-flex min-h-11 items-center self-start rounded-lg px-stack-sm"
      >
        <BrandLockup />
      </Link>
      <div className="mb-stack-lg flex items-center gap-3 border-y border-outline-variant px-stack-sm py-stack-md">
        {logoKey ? (
          <ShopLogo logoKey={logoKey} />
        ) : (
          <Icon name="storefront" className="text-3xl text-primary-ink" />
        )}
        <p className="line-clamp-2 min-w-0 font-display text-body-md font-semibold text-on-surface">
          {businessName}
        </p>
      </div>
      <nav className="flex flex-1 flex-col gap-stack-sm" aria-label="Merchant">
        {MERCHANT_NAV.map((item) => {
          const active = isActive(pathname, item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={`flex min-h-11 items-center gap-stack-md rounded-lg px-stack-md py-stack-sm text-body-md transition-colors ${
                active
                  ? "bg-primary-container font-semibold text-on-primary-container"
                  : "text-on-surface-variant hover:bg-surface-container-low"
              }`}
            >
              <Icon name={item.icon} filled={active} />
              {item.label}
            </Link>
          );
        })}
      </nav>
      <div className="mt-stack-lg flex flex-col gap-stack-sm border-t border-outline-variant pt-stack-md">
        <a
          href={SUPPORT_HREF}
          className="flex min-h-11 items-center gap-stack-md rounded-lg px-stack-md py-stack-sm text-body-md text-on-surface-variant hover:bg-surface-container-low"
        >
          <Icon name="support_agent" />
          Support
        </a>
        <LogoutButton className="flex min-h-11 w-full items-center gap-stack-md rounded-lg px-stack-md py-stack-sm text-body-md text-error hover:bg-surface-container-low">
          <Icon name="logout" />
          Log out
        </LogoutButton>
      </div>
    </aside>
  );
}
