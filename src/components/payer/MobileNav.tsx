"use client";
import { clsx } from "clsx";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "@/components/ui";
import { payerNavItems, type PayerNavItem } from "./nav-items";

// The confirm step has its own Pay and Cancel buttons at the bottom; the bar's
// scan button would sit just under them.
const HIDDEN_ON = /^\/payer\/pay\/[^/]+\/confirm$/;

// Three links share the half of the bar after the scan button, which leaves each
// 44px on the smallest phones, so the labels shrink with the screen from 12px to 10px.
const LABEL = "text-[clamp(10px,3.05vw,12px)]/4";

export function MobileNav({ swaps }: { swaps: boolean }) {
  const pathname = usePathname();
  if (HIDDEN_ON.test(pathname)) return null;
  const items = payerNavItems(swaps);
  return (
    <nav
      aria-label="Payer"
      className="fixed inset-x-0 bottom-0 bg-surface-container-lowest shadow-[0_-4px_16px_rgba(0,0,0,0.06)] z-30 grid h-16 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center border-t border-outline-variant lg:hidden"
    >
      <NavSide items={items.slice(0, 2)} pathname={pathname} />

      <Link
        href="/payer/scan"
        aria-label="Scan to Pay"
        className={clsx(
          "-mt-8 flex min-h-11 min-w-11 flex-col items-center gap-0.5 rounded-full font-bold text-primary-ink",
          LABEL,
        )}
      >
        <span className="flex h-14 w-14 items-center justify-center rounded-full bg-primary text-on-primary shadow-lg shadow-primary/30">
          <Icon name="qr_code_scanner" className="text-3xl" />
        </span>
        Pay
      </Link>

      <NavSide items={items.slice(2)} pathname={pathname} />
    </nav>
  );
}

/** The links on one side of the scan button, which stays in the middle of the bar. */
function NavSide({ items, pathname }: { items: PayerNavItem[]; pathname: string }) {
  return (
    <div className="grid auto-cols-fr grid-flow-col">
      {items.map((item) => (
        <NavLink key={item.href} item={item} pathname={pathname} />
      ))}
    </div>
  );
}

function NavLink({ item, pathname }: { item: PayerNavItem; pathname: string }) {
  const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={clsx(
        "flex min-h-11 min-w-11 flex-col items-center justify-center gap-0.5 font-semibold",
        LABEL,
        active ? "text-primary-ink" : "text-on-surface-variant",
      )}
    >
      <Icon name={item.icon} filled={active} className={active ? "text-primary" : ""} />
      {item.label}
    </Link>
  );
}
