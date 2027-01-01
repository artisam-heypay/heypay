// src/app/api/payments/quote/route.ts
import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { requireRole } from "@/server/auth/sessions";
import { assertSameOrigin } from "@/server/auth/csrf";
import { rateLimit } from "@/server/auth/rate-limit";
import { phpAmountSchema } from "@/lib/schemas/amount";
import { payableCheckout } from "@/server/merchant/checkouts";
import { payeeOfCode } from "@/server/payments/code-payee";
import { createQuote, payableAssets } from "@/server/payments/quote";
import { captureUserEvent } from "@/server/observability/analytics";

const options = {
  // Optional; defaults to XLM. USDC/USDT are gated by PAYMENT_ASSETS (SPEC §1/§4).
  asset: z.enum(["XLM", "USDC", "USDT"]).optional(),
  // With no asset given: start in the one asset the wallet can pay with, or,
  // when several can, lock no price and answer with them so the payer picks.
  chooseAsset: z.boolean().optional(),
};
const bodySchema = z.union([
  // A store's checkout already says who is paid and how much.
  z.object({ checkoutId: z.string().min(1), ...options }),
  z.object({
    merchantId: z.string().min(1),
    qrRaw: z.never().optional(),
    amountPhp: phpAmountSchema,
    ...options,
  }),
  // A scanned code no HeyPay shop owns. Who it pays is read from the code, here.
  z.object({
    qrRaw: z.string().min(1),
    merchantId: z.never().optional(),
    amountPhp: phpAmountSchema,
    ...options,
  }),
]);

const ZERO_XLM = "0.0000000";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const user = await requireRole("PAYER");
  await rateLimit(`quote:user:${user.id}`, { limit: 30, windowSec: 60 });
  const body = await parseBody(req, bodySchema);
  const checkoutId = "checkoutId" in body ? body.checkoutId : undefined;
  const paid = "checkoutId" in body ? await payableCheckout(body.checkoutId) : body;
  const { amountPhp } = paid;
  let merchantId = paid.merchantId ?? null;
  let asset = body.asset;

  let q: Awaited<ReturnType<typeof createQuote>>;
  try {
    // Before any price is looked up: a code that cannot be paid gets none.
    const payee =
      paid.merchantId !== undefined
        ? { merchantId: paid.merchantId }
        : await payeeOfCode(paid.qrRaw, amountPhp);
    merchantId = payee.merchantId;
    if (!asset && body.chooseAsset) {
      const payable = await payableAssets(user.id, amountPhp);
      if (payable.length > 1) {
        return json({
          choose: payable.map((o) => ({
            asset: o.asset,
            amountAsset: o.amountAsset.toFixed(7),
            available: o.available.toFixed(7),
          })),
        });
      }
      // None can pay: XLM, as before, and its refusal says what to do.
      asset = payable[0]?.asset;
    }
    q = await createQuote({
      payerId: user.id,
      amountPhp,
      asset,
      checkoutId,
      ...payee,
    });
  } catch (err) {
    // Refused quotes (low balance, pilot limit, disabled asset, rate unavailable) are the
    // first place a payer drops out, so they are tracked with the reason.
    captureUserEvent("payment_quote_failed", user, {
      merchant_id: merchantId,
      unregistered_qr: merchantId === null,
      asset: asset ?? "XLM",
      amount_php: amountPhp.toNumber(),
      error: (err as Error).message.slice(0, 200),
    });
    throw err;
  }
  captureUserEvent("payment_quoted", user, {
    payment_id: q.paymentId,
    merchant_id: merchantId,
    unregistered_qr: merchantId === null,
    asset: q.asset,
    settlement_asset: q.settlementAsset ?? null,
    amount_php: q.amountPhp.toNumber(),
  });
  return json({
    paymentId: q.paymentId,
    reference: q.reference,
    asset: q.asset,
    // The asset the rail receives; differs when the payment converts on the DEX.
    settlementAsset: q.settlementAsset,
    amountPhp: q.amountPhp.toFixed(2),
    rate: q.rate.toFixed(8),
    amountAsset: q.amountAsset.toFixed(7),
    // Legacy field: the XLM debited, which is zero when funding with another asset.
    amountXlm: q.asset === "XLM" ? q.amountAsset.toFixed(7) : ZERO_XLM,
    networkFeeXlm: q.networkFeeXlm.toFixed(7),
    quoteExpiresAt: q.quoteExpiresAt.toISOString(),
  });
});
