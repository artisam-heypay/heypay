import { clsx } from "clsx";
import { Icon } from "@/components/ui";

const LINK =
  "inline-flex min-h-11 items-center justify-center gap-stack-sm rounded-full px-stack-lg py-stack-sm text-body-md font-semibold whitespace-nowrap";

const FORMATS = {
  pdf: {
    icon: "print",
    label: "Download PDF",
    look: "bg-primary text-on-primary hover:brightness-110",
  },
  png: {
    icon: "image",
    label: "Download PNG",
    look: "border-2 border-primary text-primary-ink hover:bg-primary/5",
  },
} as const;

/** One file of the merchant's QR: `pdf` is a standee to print, `png` the code alone. */
export function QrDownload({
  format,
  className,
}: {
  format: keyof typeof FORMATS;
  className?: string;
}) {
  const { icon, label, look } = FORMATS[format];
  return (
    <a
      href={`/api/merchant/qr/download?format=${format}`}
      download
      className={clsx(LINK, look, className)}
    >
      <Icon name={icon} />
      {label}
    </a>
  );
}

/** Both files side by side. */
export function QrDownloads() {
  return (
    <div className="flex w-full flex-wrap gap-stack-md">
      <QrDownload format="pdf" className="flex-1" />
      <QrDownload format="png" className="flex-1" />
    </div>
  );
}
