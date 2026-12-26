import { ShopLogo } from "@/components/ui";

/** Who the payer is about to pay: the logo when the shop has one, the name and the place. */
export function PayeeHeading({
  name,
  city,
  logoKey,
}: {
  name: string;
  city: string | null;
  logoKey: string | null;
}) {
  return (
    <div className="mt-stack-sm flex items-center gap-stack-md">
      {logoKey && <ShopLogo logoKey={logoKey} />}
      <div className="min-w-0">
        <p className="break-words font-display text-headline-md">{name}</p>
        {city && <p className="text-body-sm text-on-surface-variant">{city}</p>}
      </div>
    </div>
  );
}
