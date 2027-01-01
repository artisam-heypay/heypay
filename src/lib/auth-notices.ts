// Google sign-in ends in a redirect, so a failure reaches the sign-in or sign-up
// page as an `error` code in the URL. This turns the code into the message to
// show. An unknown code shows nothing: the text never comes from the URL itself.
/** What someone reads when the mainnet pilot does not have their email on its list. */
export const PILOT_NOT_INVITED =
  "HeyPay on mainnet is an invite-only pilot, and this email is not on the list. Ask the HeyPay team for an invite.";

/** The error code of a change that wants a recent sign-in (server/admin/gate.ts). */
export const SIGN_IN_AGAIN = "SIGN_IN_AGAIN";

const NOTICES: Record<string, string> = {
  google_cancelled: "Google sign-in was cancelled.",
  google_failed: "Google sign-in did not finish. Please try again.",
  google_unverified:
    "Google has not verified that account's email address, so it cannot be used here.",
  google_unavailable: "Google sign-in is not available right now.",
  google_no_account:
    "There is no HeyPay account for that Google account yet. Choose Payer or Merchant, then continue with Google.",
  google_other_account:
    "That is a different Google account. Choose the one you use for this HeyPay account.",
  google_is_payer:
    "That Google account is already a Payer on HeyPay. Sign in with it to pay, or choose another Google account for your shop. If Payer was picked by mistake, ask the HeyPay team.",
  google_is_merchant:
    "That Google account is already a Merchant on HeyPay. Sign in with it for your shop, or choose another Google account to pay with. If Merchant was picked by mistake, ask the HeyPay team.",
  account_inactive: "This account has been turned off. Contact HeyPay support.",
  not_invited: PILOT_NOT_INVITED,
  too_many_attempts: "Too many attempts. Please wait a moment and try again.",
};

export function authNotice(code: string | string[] | undefined): string | null {
  // Own keys only: "constructor" or "__proto__" in the URL would otherwise find
  // what every object inherits, which is not a message and cannot be rendered.
  return typeof code === "string" && Object.hasOwn(NOTICES, code) ? (NOTICES[code] ?? null) : null;
}
