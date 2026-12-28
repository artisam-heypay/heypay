// src/lib/icons.ts
//
// The Material Symbols the app draws. The font is asked for with these icons
// alone, which is 8 KB instead of 325 KB. An icon that is not listed would show as
// its name in plain text, so `Icon` takes only the names below and the type check
// refuses any other: add the name here first.
export const ICON_NAMES = [
  "account_balance",
  "account_balance_wallet",
  "add_circle",
  "arrow_back",
  "arrow_forward",
  "cancel",
  "check",
  "check_circle",
  "chevron_right",
  "close",
  "close_fullscreen",
  "cloud",
  "content_copy",
  "currency_exchange",
  "dashboard",
  "download",
  "error",
  "group",
  "history",
  "image",
  "info",
  "link",
  "lock",
  "logout",
  "mail",
  "memory",
  "monitor_heart",
  "open_in_full",
  "open_in_new",
  "payments",
  "photo_camera",
  "print",
  "progress_activity",
  "qr_code_2",
  "qr_code_scanner",
  "radio_button_unchecked",
  "redeem",
  "schedule",
  "settings",
  "stacks",
  "star",
  "storefront",
  "support_agent",
  "swap_horiz",
  "sync",
  "travel_explore",
  "trending_down",
  "trending_up",
  "undo",
  "upload",
  "verified",
  "visibility",
  "visibility_off",
  "water_drop",
] as const;

export type IconName = (typeof ICON_NAMES)[number];

/** The stylesheet for those icons, each in outline and filled. Google wants the names sorted. */
export const ICON_FONT_HREF =
  "https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@24,400,0..1,0" +
  `&icon_names=${[...ICON_NAMES].sort().join(",")}&display=block`;
