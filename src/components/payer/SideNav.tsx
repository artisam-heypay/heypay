"use client";
import { clsx } from "clsx";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BrandLockup, Icon } from "@/components/ui";
import { LogoutButton } from "@/components/auth/LogoutButton";
import { SUPPORT_HREF } from "@/lib/support";
import { payerNavItems } from "./nav-items";

export function SideNav({
  username,
  swaps,
  sends = false,
}: {
  username: string;
  swaps: boolean;
  sends?: boolean;
}) {
  const pathname = usePathname();
  // Desktop sidebar has room for Send right after Add money; the phone bottom bar stays at 5 items.
  const base = payerNavItems(swaps);
  const items = sends
    ? [
        ...base.slice(0, -1),
        { href: "/payer/send", label: "Send", icon: "send" } as const,
        ...base.slice(-1),
      ]
    : base;
  return (
    <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-outline-variant bg-surface-container-lowest px-stack-md py-stack-lg lg:flex">
      <Link
        href="/payer/dashboard"
        className="mb-stack-lg inline-flex min-h-11 items-center self-start rounded-lg px-stack-sm"
      >
        <BrandLockup />
      </Link>

      <Link
        href="/payer/scan"
        className="mb-stack-lg inline-flex min-h-11 items-center justify-center gap-stack-sm rounded-full bg-ink px-stack-lg py-3 font-display font-bold text-on-ink transition-colors hover:bg-ink-raised"
      >
        Scan to Pay
        <Icon name="qr_code_scanner" />
      </Link>

      <nav className="flex flex-1 flex-col gap-stack-sm" aria-label="Payer">
        {items.map((item) => {
          const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={clsx(
                "flex min-h-11 items-center gap-stack-md rounded-lg px-stack-md py-2 text-body-md",
                active
                  ? "bg-primary-container font-bold text-on-primary-container"
                  : "text-on-surface-variant hover:bg-surface-container-low",
              )}
            >
              <Icon name={item.icon} filled={active} />
              {item.label}
            </Link>
          );
        })}
      </nav>

      <div className="mt-stack-lg flex flex-col gap-stack-sm border-t border-outline-variant pt-stack-md">
        <span className="px-stack-md text-label-md text-on-surface-variant">{username}</span>
        <a
          href={SUPPORT_HREF}
          className="flex min-h-11 items-center gap-stack-md rounded-lg px-stack-md py-2 text-body-md text-on-surface-variant hover:bg-surface-container-low"
        >
          <Icon name="support_agent" />
          Support
        </a>
        <LogoutButton className="flex min-h-11 items-center gap-stack-md rounded-lg px-stack-md py-2 text-body-md text-error hover:bg-error/5">
          <Icon name="logout" />
          Log out
        </LogoutButton>
      </div>
    </aside>
  );
}
