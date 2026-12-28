import type { ReactNode } from "react";
import { BrandLockup } from "./BrandLockup";

export function GlassHeader({ children }: { children?: ReactNode }) {
  return (
    <header className="glass sticky top-0 z-40 flex h-16 items-center justify-between px-margin-mobile lg:px-margin-desktop">
      <a href="/payer/dashboard" className="inline-flex min-h-11 items-center rounded-lg">
        <BrandLockup />
      </a>
      <div className="flex items-center gap-stack-md">{children}</div>
    </header>
  );
}
