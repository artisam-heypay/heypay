import Link from "next/link";
import type { ReactNode } from "react";
import { HeyPayMark, ShopLogo } from "@/components/ui";
import { QrDownload } from "./QrDownloads";

/**
 * The shop's QR, filling the window: the code as it stands on a counter, on the
 * brand's colour, beside the files to print and where the pesos go.
 */
export function BusinessQrCard({
  qrSvg,
  businessName,
  place,
  logoKey,
  isLive,
  payout,
}: {
  qrSvg: string;
  businessName: string;
  place?: string | null;
  logoKey?: string | null;
  /** Customers can pay the shop now; false while it is in review or suspended. */
  isLive: boolean;
  payout: { bank: string; last4: string } | null;
}) {
  return (
    <div data-full-bleed className="lg:grid lg:min-h-dvh lg:grid-cols-2 xl:grid-cols-[3fr_2fr]">
      <div className="relative flex flex-col items-center justify-center gap-stack-lg overflow-hidden bg-primary px-margin-mobile py-stack-lg text-ink lg:p-margin-desktop">
        <HeyPayMark
          dot={false}
          className="absolute -bottom-16 -right-16 h-72 w-72 text-white/25 lg:-bottom-24 lg:-right-24 lg:h-[36rem] lg:w-[36rem]"
        />
        <h1 className="relative font-display text-headline-lg-mobile lg:text-headline-lg">
          My Business QR
        </h1>
        {/* As wide as the window is tall enough for, so the whole code shows at once. */}
        <div className="relative flex w-full max-w-80 flex-col items-center gap-stack-md rounded-xl bg-surface-container-lowest p-stack-lg text-center sm:max-w-md lg:max-w-[clamp(18rem,calc(100dvh-19rem),36rem)]">
          <div className="flex max-w-full items-center gap-stack-md">
            {logoKey && <ShopLogo logoKey={logoKey} />}
            <div className={logoKey ? "min-w-0 text-left" : "min-w-0"}>
              <p className="break-words font-display text-headline-md font-semibold text-balance">
                {businessName}
              </p>
              {place && <p className="break-words text-body-md text-on-surface-variant">{place}</p>}
            </div>
          </div>
          <div
            role="img"
            aria-label={`Business QRPH code for ${businessName}`}
            className="aspect-square w-full [&_svg]:block [&_svg]:h-full [&_svg]:w-full"
            dangerouslySetInnerHTML={{ __html: qrSvg }}
          />
        </div>
      </div>

      <div className="flex min-w-0 flex-col justify-center gap-stack-lg bg-surface-container-lowest px-margin-mobile py-stack-lg lg:p-margin-desktop">
        <div className="flex flex-col gap-stack-sm">
          <h2 className="font-display text-headline-lg-mobile text-balance lg:text-headline-lg">
            {isLive ? "Put it where customers pay" : "Not ready to share yet"}
          </h2>
          <p className="max-w-prose text-body-md text-on-surface-variant lg:text-body-lg">
            {isLive
              ? "They scan it with HeyPay or any QRPH app."
              : "Your QR will be ready to share once your shop is active."}
          </p>
        </div>
        <ul className="divide-y divide-outline-variant border-y border-outline-variant">
          <Row
            title="Sign to print"
            detail="A5 page with your shop name"
            action={<QrDownload format="pdf" className="max-sm:w-full" />}
          />
          <Row
            title="QR code only"
            detail="A picture to send or add to your own sign"
            action={<QrDownload format="png" className="max-sm:w-full" />}
          />
          {payout && (
            <Row
              title="HeyPay payments go to"
              detail={
                <>
                  {payout.bank} <span className="tabular-nums">•••• {payout.last4}</span>
                </>
              }
              action={
                <Link
                  href="/merchant/settings"
                  className="inline-flex min-h-11 items-center rounded-lg font-semibold text-primary-ink underline underline-offset-4"
                >
                  Change
                </Link>
              }
            />
          )}
        </ul>
      </div>
    </div>
  );
}

function Row({ title, detail, action }: { title: string; detail: ReactNode; action: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-stack-lg gap-y-stack-md py-stack-lg">
      <div className="min-w-0 flex-[1_1_11rem]">
        <p className="font-display text-body-lg font-semibold">{title}</p>
        <p className="text-body-md text-on-surface-variant">{detail}</p>
      </div>
      {action}
    </li>
  );
}
