// src/app/api/wallet/swap/quote/route.ts
//
// What an amount of XLM or USDC swaps into right now, and the least the payer
// would receive. The payer types the amount in the coin, or in pesos for as much
// of the coin as those are worth. Reads the DEX only; nothing is held or moved.
import { z } from "zod";
import { route, json, parseQuery } from "@/lib/http";
import { dec } from "@/lib/money";
import {
  swapAmountSchema,
  swapAssetSchema,
  swapPhpSchema,
  type SwapQuoteResponse,
} from "@/lib/swap";
import { requireRole } from "@/server/auth/sessions";
import { rateLimit } from "@/server/auth/rate-limit";
import { phpToSwapAmount, quoteSwap, swapRates } from "@/server/payer/swap";

const querySchema = z.union([
  z.strictObject({ from: swapAssetSchema, amount: swapAmountSchema }),
  z.strictObject({ from: swapAssetSchema, php: swapPhpSchema }),
]);

export const GET = route(async (req) => {
  const user = await requireRole("PAYER");
  await rateLimit(`swap-quote:user:${user.id}`, { limit: 60, windowSec: 60 });
  const query = parseQuery(req, querySchema);

  const pricing = swapRates();
  const amount =
    "php" in query ? phpToSwapAmount(dec(query.php), query.from, await pricing) : dec(query.amount);
  const [quote, rates] = await Promise.all([quoteSwap(query.from, amount), pricing]);
  const body: SwapQuoteResponse = {
    from: quote.from,
    to: quote.to,
    mode: quote.mode,
    php: "php" in query ? query.php : null,
    amount: quote.amount.toFixed(7),
    estimated: quote.estimated.toFixed(7),
    minReceived: quote.minReceived.toFixed(7),
    rates,
  };
  return json(body);
});
