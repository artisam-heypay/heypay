import { logoUrl } from "@/lib/shop-logo";

/** A shop's own logo. Decorative: the shop's name is always written beside it. */
export function ShopLogo({ logoKey }: { logoKey: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- already drawn small, and cached for good
    <img
      src={logoUrl(logoKey)}
      alt=""
      width={56}
      height={56}
      // White behind it: a logo with no background is usually drawn for paper.
      className="h-14 w-14 shrink-0 rounded-lg border border-outline-variant bg-white object-contain"
    />
  );
}
