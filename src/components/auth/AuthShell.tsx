import type { ReactNode } from "react";
import { BrandLockup, HeyPayMark } from "@/components/ui";

/**
 * The frame of the pages around signing in. The HeyPay logo and the title stay in
 * the same place on each of them, however long the form beside the mark grows.
 */
export function AuthShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-2">
      <div className="sticky top-0 hidden h-dvh overflow-hidden bg-primary p-margin-desktop lg:block">
        <HeyPayMark className="animate-mark-in h-full w-full text-white" />
      </div>
      <main className="mx-auto flex min-h-dvh w-full max-w-lg flex-col gap-stack-lg px-margin-mobile py-margin-desktop sm:pt-24">
        <BrandLockup />
        <h1 className="font-display text-headline-lg-mobile text-balance text-on-surface sm:text-headline-lg">
          {title}
        </h1>
        {children}
      </main>
    </div>
  );
}
