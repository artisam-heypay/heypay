"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { BrandLockup } from "./BrandLockup";

/**
 * The HeyPay logo above a phone's page, where there is no side menu to carry it.
 * Only on the pages named in `on`: scanning and paying use the whole screen.
 */
export function MobileTopBar({
  home,
  on,
  children,
}: {
  home: string;
  on: readonly string[];
  children?: ReactNode;
}) {
  const pathname = usePathname();
  if (!on.includes(pathname ?? "")) return null;
  return (
    <header className="flex h-16 items-center justify-between gap-stack-md border-b border-outline-variant bg-surface-container-lowest px-margin-mobile lg:hidden">
      <Link href={home} className="inline-flex min-h-11 items-center rounded-lg">
        <BrandLockup />
      </Link>
      {children}
    </header>
  );
}
