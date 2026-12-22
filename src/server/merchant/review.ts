// src/server/merchant/review.ts
//
// Whether an admin looks at a merchant before payers can pay it. HeyPay cannot
// tell by itself that a printed QR code belongs to the merchant who links it, so
// without a review anyone could link another shop's code to their own bank account.
import "server-only";
import { MerchantStatus } from "@/generated/prisma/client";
import { isMainnet } from "@/server/stellar/horizon";

/** Unset, it is on for Stellar mainnet and off elsewhere. "false" or "0" turns it off. */
export function merchantReviewGate(): boolean {
  const flag = (process.env.MERCHANT_REVIEW_GATE ?? "").trim().toLowerCase();
  return flag === "" ? isMainnet() : flag !== "false" && flag !== "0";
}

/**
 * The status change that goes with a new QR code or bank account: a merchant
 * already approved goes back to review, since that is what was approved.
 */
export function reviewAgain(current: MerchantStatus): { status?: MerchantStatus } {
  return merchantReviewGate() && current === MerchantStatus.ACTIVE
    ? { status: MerchantStatus.PENDING_REVIEW }
    : {};
}
