import type { ReactNode } from "react";
import { Icon } from "@/components/ui";

const corner = "absolute h-6 w-6 border-primary";

/** The square the camera shows in. Before it is on, the square says what it is for. */
export function ScanFrame({ live, children }: { live: boolean; children: ReactNode }) {
  return (
    // Cap height on both phones and desktop so the camera/upload buttons stay above
    // Safari's bars and the mobile bottom nav.
    <div className="relative aspect-square max-h-[calc(100dvh-25rem)] min-h-64 overflow-hidden rounded-xl border-2 border-primary/30 bg-surface-container lg:max-h-[calc(100dvh-18rem)]">
      {children}
      {!live && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-stack-sm p-stack-lg text-center">
          <Icon name="qr_code_scanner" className="text-6xl text-primary-ink" />
          <p className="max-w-60 text-body-md text-on-surface-variant">
            Turn on the camera, then hold the shop&apos;s code inside this square.
          </p>
        </div>
      )}
      <span aria-hidden className={`${corner} left-2 top-2 border-l-2 border-t-2`} />
      <span aria-hidden className={`${corner} right-2 top-2 border-r-2 border-t-2`} />
      <span aria-hidden className={`${corner} bottom-2 left-2 border-b-2 border-l-2`} />
      <span aria-hidden className={`${corner} bottom-2 right-2 border-b-2 border-r-2`} />
      {/* animated scan line (decorative; disabled under reduced-motion) */}
      {live && <div aria-hidden className="animate-scan absolute inset-x-0 h-0.5 bg-primary/70" />}
    </div>
  );
}
