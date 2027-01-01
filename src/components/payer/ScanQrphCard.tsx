import Link from "next/link";
import { HeyPayMark, Icon } from "@/components/ui";

export function ScanQrphCard() {
  return (
    <section
      aria-labelledby="scan-heading"
      className="relative flex flex-col items-start gap-stack-md overflow-hidden rounded-xl bg-ink p-stack-lg text-on-ink lg:self-stretch"
    >
      <h2 id="scan-heading" className="font-display text-headline-md font-bold">
        Scan to Pay
      </h2>
      <p className="max-w-52 text-body-md text-on-ink-variant">Pay any shop that takes HeyPay.</p>
      <Link
        href="/payer/scan"
        className="relative z-10 inline-flex min-h-11 items-center gap-stack-sm rounded-full bg-primary px-stack-lg py-3 font-display font-bold text-on-primary hover:brightness-110 focus-visible:outline-on-ink"
      >
        <Icon name="qr_code_scanner" className="text-xl" />
        Open scanner
      </Link>
      <HeyPayMark
        dot={false}
        className="absolute -bottom-6 -right-6 h-36 w-36 text-primary lg:static lg:-mb-14 lg:-mr-14 lg:mt-auto lg:h-auto lg:w-3/4 lg:self-end"
      />
    </section>
  );
}
