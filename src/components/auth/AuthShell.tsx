import type { ReactNode } from "react";
import { BrandLockup } from "@/components/ui";

/**
 * The frame of the pages around signing in. The HeyPay mark and the title stay in
 * the same place on each of them, however long the form under them grows.
 */
export function AuthShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col gap-stack-lg px-margin-mobile py-margin-desktop sm:pt-24">
      <BrandLockup />
      <h1 className="font-display text-headline-lg-mobile text-balance text-on-surface sm:text-headline-lg">
        {title}
      </h1>
      {children}
    </main>
  );
}
