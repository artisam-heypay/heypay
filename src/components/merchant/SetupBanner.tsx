"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "@/components/ui";
import type { SetupState } from "@/server/merchant/service";

export function SetupBanner({
  setup,
  merchantStatus,
}: {
  setup: SetupState;
  /** Keep a "Review and submit" prompt visible while a complete draft has not been submitted yet. */
  merchantStatus?: string | null;
}) {
  // The onboarding page is where the banner sends the merchant: not shown there.
  const onOnboarding = usePathname()?.startsWith("/merchant/onboarding") ?? false;
  const unsubmittedDraft = setup.isComplete && merchantStatus === "DRAFT";
  if ((setup.isComplete && !unsubmittedDraft) || onOnboarding) return null;

  const steps = [
    { done: setup.hasBusiness, label: "Your shop" },
    { done: setup.hasSettlement, label: "Where we send your pesos" },
    { done: setup.hasQrph, label: "Your QR code" },
  ];
  return (
    <div className="mb-stack-lg rounded-xl border border-primary/40 bg-tint p-stack-lg group-has-[[data-full-bleed]]/main:m-margin-mobile">
      <div className="flex flex-wrap items-center justify-between gap-stack-md">
        <div>
          <p className="font-display text-headline-md text-ink">
            {unsubmittedDraft ? "Ready to finish setup" : "Finish setting up your business"}
          </p>
          <p className="text-body-sm text-on-surface-variant">
            {unsubmittedDraft
              ? "Review your details and submit to start taking payments."
              : "Complete every step to start accepting payments."}
          </p>
        </div>
        <Link
          href={unsubmittedDraft ? "/merchant/onboarding?step=4" : "/merchant/onboarding"}
          className="inline-flex min-h-11 items-center gap-stack-sm rounded-full bg-ink px-stack-lg py-stack-sm font-display text-body-md font-semibold text-on-ink transition-transform hover:-translate-y-0.5"
        >
          {unsubmittedDraft ? "Review and submit" : "Complete onboarding"}
          <Icon name="arrow_forward" />
        </Link>
      </div>
      <ul className="mt-stack-md flex flex-wrap gap-stack-md">
        {steps.map((s) => (
          <li key={s.label} className="flex items-center gap-stack-sm text-body-sm">
            <Icon
              name={s.done ? "check_circle" : "radio_button_unchecked"}
              filled={s.done}
              className={s.done ? "text-primary-ink" : "text-outline"}
            />
            <span className="sr-only">{s.done ? "Done: " : "To do: "}</span>
            {s.label}
          </li>
        ))}
      </ul>
    </div>
  );
}
