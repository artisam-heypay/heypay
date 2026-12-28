import { Icon } from "./Icon";

/** The wallet mark and the HeyPay name, as every menu and page header shows them. */
export function BrandLockup() {
  return (
    <span className="inline-flex items-center gap-stack-sm">
      <Icon name="account_balance_wallet" filled className="text-3xl text-primary" />
      <span className="font-display text-headline-md font-bold text-primary">HeyPay</span>
    </span>
  );
}
