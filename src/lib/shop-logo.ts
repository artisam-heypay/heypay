// src/lib/shop-logo.ts
//
// What a shop's logo upload accepts and where a logo is served, shared by the
// route, the settings form and the pages that show it.

// Room for a phone photo. Next.js itself stops reading a request body at 10 MB.
export const LOGO_MAX_BYTES = 8 * 1024 * 1024;
export const LOGO_TOO_BIG = "Choose a picture under 8 MB.";
export const LOGO_FORMATS = ["png", "jpeg", "webp"] as const;
export const LOGO_ACCEPT = LOGO_FORMATS.map((format) => `image/${format}`).join(",");

export function logoUrl(key: string): string {
  return `/api/merchant/logo/${encodeURIComponent(key)}`;
}
