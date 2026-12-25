import type { Role } from "@/generated/prisma/client";

export function dashboardPath(role: Role): "/payer/dashboard" | "/merchant/dashboard" | "/admin" {
  switch (role) {
    case "PAYER":
      return "/payer/dashboard";
    case "MERCHANT":
      return "/merchant/dashboard";
    case "ADMIN":
      return "/admin";
  }
}

/** Where someone changes their own password; an admin has a page of its own for that. */
export const PASSWORD_PAGES = ["/payer/settings", "/merchant/settings"] as const;
export type PasswordPage = (typeof PASSWORD_PAGES)[number];

export function passwordPage(role: Role): PasswordPage | null {
  switch (role) {
    case "PAYER":
      return "/payer/settings";
    case "MERCHANT":
      return "/merchant/settings";
    case "ADMIN":
      return null;
  }
}

/** Holds the store's payment link a signed-out payer opened, while they sign in. */
export const PAY_LINK_COOKIE = "heypay_pay_link";
export const PAY_LINK_TTL_SEC = 60 * 30;

/** A checkout's own page and nothing else, so the cookie can never send anyone elsewhere. */
export function isPayLink(path: string | undefined): path is string {
  return /^\/payer\/checkout\/chk_[0-9a-f]{20}$/.test(path ?? "");
}
