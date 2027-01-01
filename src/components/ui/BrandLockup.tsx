import { HeyPayLogo } from "./HeyPayLogo";

/** The HeyPay logo and name, as every menu and page header shows them. */
export function BrandLockup() {
  return (
    <span className="inline-flex items-center gap-2.5">
      <HeyPayLogo size={36} className="shrink-0" />
      <span className="font-display text-headline-md font-bold text-ink">HeyPay</span>
    </span>
  );
}
