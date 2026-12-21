import { Icon } from "@/components/ui";

/** Shown before a payer pays a QR code no HeyPay merchant owns. */
export function UnverifiedPayeeNotice() {
  return (
    <p className="mt-stack-sm flex items-start gap-stack-sm rounded-lg bg-surface-container p-stack-md text-body-sm text-on-surface">
      <Icon name="info" className="shrink-0 text-primary" />
      <span>
        Not a HeyPay-verified merchant. This name comes from the QR code and may be partly hidden,
        so check it is who you mean to pay.
      </span>
    </p>
  );
}
