// What the swap API accepts and returns, shared by the routes and the swap screen.
import { z } from "zod";

/** A positive Stellar amount: up to 7 decimal places, as a string. */
export const swapAmountSchema = z
  .string()
  .trim()
  .regex(/^\d{1,12}(\.\d{1,7})?$/, "Enter an amount with up to 7 decimal places.")
  .refine((v) => Number(v) > 0, "Enter an amount above zero.");

/** A positive peso amount: up to 2 decimal places, as a string. */
export const swapPhpSchema = z
  .string()
  .trim()
  .regex(/^\d{1,9}(\.\d{1,2})?$/, "Enter an amount in pesos with up to 2 decimal places.")
  .refine((v) => Number(v) > 0, "Enter an amount above zero.");

export const swapAssetSchema = z.enum(["XLM", "USDC"]);
export type SwapAsset = z.infer<typeof swapAssetSchema>;

/** Pesos for one coin, as strings; null for a coin with no price. */
export type SwapRates = Record<SwapAsset, string | null>;

export type SwapQuoteResponse = {
  from: string;
  to: string;
  /** strict_send spends exactly `amount`; strict_receive receives exactly `minReceived`. */
  mode: "strict_send" | "strict_receive";
  /** The pesos the payer typed, when `amount` was worked out from them; null otherwise. */
  php: string | null;
  amount: string;
  estimated: string;
  minReceived: string;
  rates: SwapRates;
};

/** One swap, as the payer confirmed it. */
export const swapRequestSchema = z.object({
  /** Names that confirmation, so that asking twice swaps once. */
  requestId: z.uuid(),
  from: swapAssetSchema,
  amount: swapAmountSchema,
  minReceived: swapAmountSchema,
});
export type SwapRequest = z.infer<typeof swapRequestSchema>;

export type SwapResponse = {
  txHash: string;
  txUrl: string;
  from: string;
  to: string;
  sent: string;
  received: string;
};
