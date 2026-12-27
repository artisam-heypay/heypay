"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LogoutButton } from "@/components/auth/LogoutButton";
import { SUPPORT_HREF } from "@/lib/support";

export const MERCHANT_NAV = [
  { href: "/merchant/dashboard", label: "Dashboard", icon: "dashboard" },
  { href: "/merchant/transactions", label: "Transactions", icon: "history" },
  { href: "/merchant/qr", label: "My QR", icon: "qr_code_2" },
  { href: "/merchant/settings", label: "Settings", icon: "settings" },
] as const;

/** Whether `item` is the section the merchant is in, sub-pages included. */
export function isActive(pathname: string | null, href: string): boolean {
  return pathname === href || Boolean(pathname?.startsWith(`${href}/`));
}

export function SideNav({ businessName }: { businessName: string }) {
  // Read in the browser: the layout around this does not render again when the
  // merchant moves between its pages.
  const pathname = usePathname();
  return (
    <aside className="fixed inset-y-0 left-0 hidden w-64 flex-col border-r border-outline-variant bg-surface-container-low p-stack-lg lg:flex">
      <div className="mb-stack-lg flex items-center gap-stack-sm">
        <span className="material-symbols-outlined icon-filled text-primary">
          account_balance_wallet
        </span>
        <span className="text-headline-md font-bold text-primary">HeyPay</span>
      </div>
      <div className="mb-stack-lg rounded-lg bg-surface-container p-stack-md">
        <p className="text-label-md uppercase text-on-surface-variant">Business</p>
        <p className="truncate text-body-md font-medium text-on-surface">{businessName}</p>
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
                  : "text-on-surface-variant hover:bg-surface-container-high"
              }`}
            >
              <span className={`material-symbols-outlined ${active ? "icon-filled" : ""}`}>
                {item.icon}
              </span>
              {item.label}
            </Link>
          );
        })}
      </nav>
      <div className="mt-stack-lg flex flex-col gap-stack-sm border-t border-outline-variant pt-stack-md">
        <a
          href={SUPPORT_HREF}
          className="flex min-h-11 items-center gap-stack-md px-stack-md py-stack-sm text-body-md text-on-surface-variant hover:bg-surface-container-high"
        >
          <span className="material-symbols-outlined">support_agent</span>Support
        </a>
        <LogoutButton className="flex min-h-11 w-full items-center gap-stack-md px-stack-md py-stack-sm text-body-md text-error hover:bg-surface-container-high">
          <span className="material-symbols-outlined">logout</span>Log out
        </LogoutButton>
      </div>
    </aside>
  );
}
