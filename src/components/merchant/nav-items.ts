export const MERCHANT_NAV = [
  { href: "/merchant/dashboard", label: "Dashboard", icon: "dashboard" },
  { href: "/merchant/transactions", label: "Transactions", icon: "receipt" },
  { href: "/merchant/qr", label: "My QR", icon: "qr_code_2" },
  { href: "/merchant/settings", label: "Settings", icon: "settings" },
] as const;

/** Whether `item` is the section the merchant is in, sub-pages included. */
export function isActive(pathname: string | null, href: string): boolean {
  return pathname === href || Boolean(pathname?.startsWith(`${href}/`));
}
