// src/server/merchant/review.ts
//
// Whether an admin looks at a merchant before payers can pay it. HeyPay cannot
// tell by itself that a printed QR code belongs to the merchant who links it, so
// without a review anyone could link another shop's code to their own bank account.
import "server-only";
import { MerchantStatus, Prisma } from "@/generated/prisma/client";
import { conflict, forbidden } from "@/lib/errors";
import { anyQrEnabled } from "@/server/rails/qr";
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

/** Refuses a suspended merchant's own changes to where payers' money goes. */
export function assertNotSuspended(merchant: { status: MerchantStatus }): void {
  if (merchant.status === MerchantStatus.SUSPENDED) {
    throw forbidden("This merchant account is suspended");
  }
}

/**
 * Refuses a payment that could be paid when it was quoted and cannot be now: its merchant
 * was suspended or sent to review, or it pays a code without a shop and that was turned off.
 */
export function assertTakesPayments(merchant: { status: MerchantStatus } | null): void {
  if (!merchant && !anyQrEnabled()) {
    throw conflict("This QR code can't be paid right now. Nothing was sent.");
  }
  if (merchant && merchant.status !== MerchantStatus.ACTIVE) {
    throw conflict("This merchant cannot take payments right now. Nothing was sent.");
  }
}

/** The same rule for a payment's own update, since the merchant may change after it was read. */
export const MERCHANT_TAKES_PAYMENTS = {
  OR: [{ merchantId: null }, { merchant: { status: MerchantStatus.ACTIVE } }],
} satisfies Prisma.PaymentWhereInput;

/**
 * Runs an update made for the merchant as it was read (`where: { id, updatedAt }`),
 * and refuses it when somebody changed the merchant since: an approval must not land
 * on a QR code or account the admin never saw, nor an edit undo a suspension.
 */
export async function unlessChanged<T>(update: Promise<T>): Promise<T> {
  return update.catch((err: unknown) => {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
      throw conflict("This merchant was just changed. Reload the page and check it again.");
    }
    throw err;
  });
}
