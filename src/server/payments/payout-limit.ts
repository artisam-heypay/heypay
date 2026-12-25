// src/server/payments/payout-limit.ts
import "server-only";
import { badRequest } from "@/lib/errors";
import { dec, type Decimal } from "@/lib/money";
import { INSTAPAY_MAX_CENTAVOS } from "@/server/rails/paymongo";

/** Refuses an amount PayMongo cannot pay out in one InstaPay transfer. */
export function assertWithinPayoutLimit(amountPhp: Decimal): void {
  const railEnv = (process.env.PAYMENT_RAIL ?? "")
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .toLowerCase();
  const maxPhp = dec(INSTAPAY_MAX_CENTAVOS).dividedBy(100);
  if (railEnv === "paymongo" && amountPhp.greaterThan(maxPhp)) {
    throw badRequest(`Single merchant payouts over InstaPay are limited to ₱${maxPhp.toFixed(2)}.`);
  }
}
