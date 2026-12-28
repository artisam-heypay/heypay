import Link from "next/link";
import { Icon } from "@/components/ui";

export function ScanQrphCard() {
  return (
    <div className="flex flex-col items-start gap-stack-md self-start rounded-xl bg-primary p-stack-lg text-on-primary">
      <Icon name="qr_code_scanner" className="text-5xl" />
      <h2 className="font-display text-headline-md">Scan to Pay</h2>
      <p className="text-body-md font-medium text-on-primary-container">
        Pay any shop that takes HeyPay.
      </p>
      <Link
        href="/payer/scan"
        className="inline-flex min-h-11 items-center gap-stack-sm rounded-full bg-secondary px-stack-lg py-3 font-display font-bold text-on-secondary hover:brightness-110 focus-visible:outline-on-primary-container"
      >
        Scan to Pay
        <Icon name="arrow_forward" />
      </Link>
    </div>
  );
}
