import { QrDownloads } from "./QrDownloads";

export function BusinessQrCard({ qrSvg, businessName }: { qrSvg: string; businessName: string }) {
  return (
    <div className="tonal-card mx-auto flex max-w-lg flex-col items-center gap-stack-lg rounded-xl p-stack-lg lg:p-margin-desktop">
      <h1 className="font-display text-headline-lg-mobile lg:text-headline-lg">My Business QR</h1>
      <p className="text-center font-display text-headline-md text-on-surface">{businessName}</p>
      <div
        role="img"
        aria-label={`Business QRPH code for ${businessName}`}
        className="w-64 rounded-xl border border-outline-variant bg-surface-container-lowest p-stack-lg [&_svg]:h-full [&_svg]:w-full"
        dangerouslySetInnerHTML={{ __html: qrSvg }}
      />
      <QrDownloads />
    </div>
  );
}
