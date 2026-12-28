const PAYER_NAV_ITEMS = [
  { href: "/payer/dashboard", label: "Dashboard", icon: "dashboard" },
  { href: "/payer/transactions", label: "History", icon: "history" },
  { href: "/payer/swap", label: "Swap", icon: "swap_horiz" },
  { href: "/payer/prefund", label: "Add money", icon: "add_circle" },
  { href: "/payer/settings", label: "Settings", icon: "settings" },
] as const;

export type PayerNavItem = (typeof PAYER_NAV_ITEMS)[number];

/** The payer's menu, without Swap while swaps are switched off. */
export function payerNavItems(swaps: boolean): PayerNavItem[] {
  return PAYER_NAV_ITEMS.filter((item) => swaps || item.href !== "/payer/swap");
}
