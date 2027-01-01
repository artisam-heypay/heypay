"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ADMIN_NAV, activeAdminKey } from "./AdminSideNav";
import { LogoutButton } from "@/components/auth/LogoutButton";
import { BrandLockup, Icon } from "@/components/ui";

// The sidebar is lg-only, so on a phone the admin console had no navigation and no way
// to log out. This is the mobile counterpart: a top bar carrying logout (the sidebar's
// only home for it) and a bottom tab bar for the sections.
export function AdminMobileNav() {
  const active = activeAdminKey(usePathname());

  return (
    <>
      <header className="glass sticky top-0 z-40 flex h-16 items-center justify-between gap-stack-sm px-margin-mobile lg:hidden">
        <span className="flex min-w-0 items-center gap-stack-sm">
          <BrandLockup />
          <span className="rounded-lg bg-surface-container-high px-2 py-0.5 text-label-md text-on-surface-variant">
            Admin
          </span>
        </span>
        <LogoutButton className="flex min-h-11 shrink-0 items-center gap-stack-sm rounded-lg px-stack-sm text-body-md text-error hover:bg-surface-container-high">
          <Icon name="logout" />
          Log out
        </LogoutButton>
      </header>

      <nav
        aria-label="Admin"
        className="fixed inset-x-0 bottom-0 bg-surface-container-lowest z-40 flex h-16 items-stretch border-t border-outline-variant lg:hidden"
      >
        {ADMIN_NAV.map((item) => {
          const isActive = item.key === active;
          return (
            <Link
              key={item.key}
              href={item.href}
              aria-current={isActive ? "page" : undefined}
              className={`flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-0.5 text-label-md ${
                isActive ? "text-primary-ink" : "text-on-surface-variant"
              }`}
            >
              <Icon
                name={item.icon}
                filled={isActive}
                className={isActive ? "text-primary-ink" : ""}
              />
              {/* Smaller than the token: six of these share a phone's width. */}
              <span className="w-full truncate text-center text-[10px] tracking-normal">
                {item.label}
              </span>
            </Link>
          );
        })}
      </nav>
    </>
  );
}
