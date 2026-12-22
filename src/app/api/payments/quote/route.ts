// src/app/api/payments/quote/route.ts
import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { requireRole } from "@/server/auth/sessions";
import { assertSameOrigin } from "@/server/auth/csrf";
import { rateLimit } from "@/server/auth/rate-limit";
import { dec } from "@/lib/money";
import { createQuote, payableAssets } from "@/server/payments/quote";
import { captureUserEvent } from "@/server/observability/analytics";

const bodySchema = z
  .object({
    merchantId: z.string().min(1).optional(),
    // A scanned code no HeyPay merchant owns, in place of `merchantId`.
    qrRaw: z.string().min(1).max(1024).optional(),
    amountPhp: z
      .union([z.string(), z.number()])
      .refine((v) => {
        if (typeof v === "string") {
          const trimmed = v.trim();
          if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) return false;
        } else if (!Number.isFinite(v) || v <= 0) {
          return false;
        }
        try {
          const d = dec(v);
          return d.isFinite() && d.greaterThan(0) && d.decimalPlaces() <= 2 && d.lte("1000000000");
        } catch {
          return false;
        }
      }, "amount must be a positive peso amount with at most 2 decimal places")
      .transform((v) => dec(typeof v === "string" ? v.trim() : v)),
    // Optional; defaults to XLM. USDC/USDT are gated by PAYMENT_ASSETS (SPEC §1/§4).
    asset: z.enum(["XLM", "USDC", "USDT"]).optional(),
    // With no asset given: start in the one asset the wallet can pay with, or,
    // when several can, lock no price and answer with them so the payer picks.
    chooseAsset: z.boolean().optional(),
  })
  .refine((b) => Boolean(b.merchantId) !== Boolean(b.qrRaw), "give merchantId or qrRaw");

const ZERO_XLM = "0.0000000";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const user = await requireRole("PAYER");
  await rateLimit(`quote:user:${user.id}`, { limit: 30, windowSec: 60 });
  const body = await parseBody(req, bodySchema);
  const { merchantId, qrRaw, amountPhp } = body;
  const unregistered_qr = Boolean(qrRaw);
  let asset = body.asset;

  let q: Awaited<ReturnType<typeof createQuote>>;
  try {
    if (!asset && body.chooseAsset) {
      const options = await payableAssets(user.id, amountPhp);
      if (options.length > 1) {
        return json({
          choose: options.map((o) => ({
            asset: o.asset,
            amountAsset: o.amountAsset.toFixed(7),
            available: o.available.toFixed(7),
          })),
        });
      }
      // None can pay: XLM, as before, and its refusal says what to do.
      asset = options[0]?.asset;
    }
    q = await createQuote({
      payerId: user.id,
      amountPhp,
      asset,
      ...(qrRaw ? { qrRaw } : { merchantId: merchantId! }),
    });
  } catch (err) {
    // Refused quotes (low balance, pilot limit, disabled asset, rate unavailable) are the
    // first place a payer drops out, so they are tracked with the reason.
    captureUserEvent("payment_quote_failed", user, {
      merchant_id: merchantId,
      unregistered_qr,
      asset: asset ?? "XLM",
      amount_php: amountPhp.toNumber(),
      error: (err as Error).message.slice(0, 200),
    });
    throw err;
  }
  captureUserEvent("payment_quoted", user, {
    payment_id: q.paymentId,
    merchant_id: merchantId,
    unregistered_qr,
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
