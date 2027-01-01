// src/server/rails/provider.ts
import type { PaymentAsset } from "@/lib/assets";
import { Decimal } from "@/lib/money";

/** `rate` is 1 unit of the sell asset in PHP; `assetAmount` is what the payer must send. */
export type Quote = {
  asset: PaymentAsset;
  rate: Decimal;
  phpAmount: Decimal;
  assetAmount: Decimal;
  expiresAt: Date;
  /** Where the rate came from, e.g. COINSPH, CMC or MOCK; recorded with the quote. */
  source: string;
};
export type BankPayout = { bankCode: string; accountName: string; accountNumber: string };
/**
 * The rail's own response, kept only for internal logging/redacted analytics.
 * Never used to decide settlement state, and redacted to an allowlist before
 * reaching external telemetry.
 */
export type RailPayload = Record<string, unknown>;
export type PayoutResult = { payoutRef: string; raw?: RailPayload };
export type PayoutStatus = {
  state: "PENDING" | "SETTLED" | "FAILED";
  netPhp?: Decimal;
  feePhp?: Decimal;
  /** The rail's reason when `state` is FAILED, e.g. Xendit's `failure_code`. */
  failureCode?: string;
  /** The rail's own status string, e.g. Xendit's `ACCEPTED` or `SUCCEEDED`. */
  railStatus?: string;
  /** The payment reference the rail holds for this payout, when it says one. */
  madeFor?: string;
  raw?: RailPayload;
};

/** The rail has no payout under this reference, and was asked not to create one. */
export class PayoutNotFoundError extends Error {
  constructor(ref: string) {
    super(`The rail has no payout for ${ref}, and a new one may no longer be sent`);
    this.name = "PayoutNotFoundError";
  }
}

/**
 * Where settlement sends the payer's crypto. `memo` is an address tag the
 * receiver needs to credit the deposit; null means none is required and the
 * payment's own reference is used.
 */
export type CryptoDepositAddress = { address: string; memo: string | null };

/**
 * A settlement rail: HeyPay collects the payer's crypto at `getDepositAddress`
 * and pays the merchant PHP with `createPayout`. The two legs are independent —
 * the rail never trades the crypto, so the merchant is paid from HeyPay's own
 * PHP balance at the rail.
 */
export interface PaymentRailProvider {
  /** Whether a payer may fund a payment with `asset` on this rail. */
  supportsAsset(asset: PaymentAsset): boolean;
  /** Where the payer's `asset` is sent, resolved at settlement time. */
  getDepositAddress(asset: PaymentAsset): Promise<CryptoDepositAddress>;
  getQuote(input: { sell: PaymentAsset; buy: "PHP"; phpAmount: Decimal }): Promise<Quote>;
  /**
   * Pays `phpAmount` into the merchant's bank or e-wallet. `ref` is the
   * payment reference and doubles as the idempotency key, so a retried call
   * never pays twice. `receiptEmail` receives the rail's payout receipt.
   */
  createPayout(input: {
    ref: string;
    phpAmount: Decimal;
    bank: BankPayout;
    receiptEmail: string | null;
    /** True when a prior worker already claimed this payout; run reference recovery before POSTing. */
    isRetry?: boolean;
    /**
     * Return a payout the rail already has for `ref`, and throw a
     * PayoutNotFoundError rather than create one. A rail that cannot look one up
     * by `ref` always throws it.
     */
    onlyExisting?: boolean;
  }): Promise<PayoutResult>;
  getPayoutStatus(payoutRef: string): Promise<PayoutStatus>;
  /**
   * Asks the rail to stop a payout it has not sent yet, and returns where the
   * payout stands afterwards. FAILED means it will not be paid; PENDING or
   * SETTLED means the rail could not stop it. A rail refusing to cancel is an
   * answer, not an error.
   */
  cancelPayout(payoutRef: string): Promise<PayoutStatus>;
}

/** How a payout already created is followed and stopped, whichever rail holds it. */
export type PayoutTracker = Pick<PaymentRailProvider, "getPayoutStatus" | "cancelPayout">;

/**
 * Pays a QR Ph code itself, for a recipient HeyPay holds no bank details for.
 * `ref` is the payment reference and doubles as the idempotency key.
 */
export interface QrPayoutRail extends PayoutTracker {
  createQrPayout(input: {
    ref: string;
    phpAmount: Decimal;
    qrString: string;
    /** The name on the code, to keep it out of errors and logs. */
    payeeName: string | null;
  }): Promise<PayoutResult>;
}

/**
 * The HeyPay treasury: the Stellar account every payer's crypto is sent to.
 * Null when unset, so callers can refuse rather than pay to nowhere.
 */
export function treasuryAddress(): string | null {
  const value = process.env.HEYPAY_TREASURY_PUBLIC_KEY?.trim();
  return value ? value : null;
}
