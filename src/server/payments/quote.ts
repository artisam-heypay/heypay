// src/server/payments/quote.ts
import "server-only";
import { dec, phpToAsset, Decimal } from "@/lib/money";
import { db } from "@/server/db";
import { rail } from "@/server/rails";
import { walletService } from "@/server/stellar/wallet";
import { escrowAppliesTo, escrowFeeEstimateXlm } from "@/server/stellar/escrow-config";
import { withRetry } from "@/lib/retry";
import { AppError, badRequest, conflict, notFound } from "@/lib/errors";
import {
  isOwnWalletRefusal,
  type AssetMismatchCause,
  type PaymentRefusal,
} from "@/lib/payment-refusal";
import { assertAssetEnabled, enabledAssets, isIssuedAsset, type PaymentAsset } from "@/lib/assets";
import { getAssetBalance } from "@/server/wallet/balances";
import { getOwnWallet, nonCustodialEnabled, ownWalletAccount } from "@/server/wallet/external";
import type { Payee } from "./code-payee";
import { assertOwnWalletFunds, ownWalletRouteRefused } from "./own-wallet";
import { assertWithinPayoutLimit } from "./payout-limit";
import { assertWithinPilotLimits } from "./pilot-limits";
import { newPaymentReference } from "./reference";
import { paymentRefused } from "./refusal";
import { resolveSettlementRoute, type RouteRefusal } from "./settlement-route";

// One Stellar payment operation costs the base fee of 100 stroops = 0.0000100 XLM.
// Fees are charged in XLM for every asset, so a USDC payment still needs a sliver
// of XLM in the wallet.
export const STELLAR_BASE_FEE_XLM: Decimal = dec("0.0000100");

export type CreateQuoteInput = {
  payerId: string;
  amountPhp: Decimal;
  asset?: PaymentAsset;
  /** The merchant's checkout this pays, already checked to be payable. */
  checkoutId?: string;
} & Payee;
export type CreateQuoteResult = {
  paymentId: string;
  reference: string;
  asset: PaymentAsset;
  amountPhp: Decimal;
  rate: Decimal;
  amountAsset: Decimal;
  networkFeeXlm: Decimal;
  /** The asset HeyPay receives — always the payer's own asset. */
  settlementAsset: PaymentAsset;
  quoteExpiresAt: Date;
};

/**
 * The wallet a payment would come from. A payer who chose their own wallet pays
 * from that account: it is the one the route and the funds are checked for, and
 * no HeyPay balance comes into it.
 */
async function payingWallet(payerId: string) {
  const wallet = await db.custodialWallet.findUnique({ where: { userId: payerId } });
  if (!wallet) throw conflict("payer wallet not found");
  const own = nonCustodialEnabled() ? ownWalletAccount(await getOwnWallet(payerId)) : null;
  return { wallet, own };
}

/**
 * An asset the payer could pay with: about how much of it the payment takes, and
 * how much of it the paying wallet has.
 */
export type PayOption = { asset: PaymentAsset; amountAsset: Decimal; available: Decimal };

/** How much of `asset` the paying wallet has: the HeyPay balance, or the own wallet's on-chain one. */
async function heldAmount(
  paying: { wallet: { id: string }; own: string | null },
  asset: PaymentAsset,
): Promise<Decimal> {
  if (!paying.own) return (await getAssetBalance(db, paying.wallet.id, asset)).available;
  const balances = await walletService.getBalances(paying.own, [asset]);
  return balances.find((b) => b.asset === asset)?.balance ?? dec("0");
}

/**
 * The enabled assets the paying wallet holds enough of for `amountPhp`, fees
 * included, in the order HeyPay lists them. It is a first look to choose by:
 * no price is locked, and the quote for the asset chosen checks everything again.
 */
export async function payableAssets(payerId: string, amountPhp: Decimal): Promise<PayOption[]> {
  await assertWithinPilotLimits(db, { payerId, amountPhp });
  const paying = await payingWallet(payerId);
  const { wallet, own } = paying;
  const options: PayOption[] = [];
  for (const asset of enabledAssets()) {
    try {
      const { rate } = await rail.getQuote({ sell: asset, buy: "PHP", phpAmount: amountPhp });
      const amountAsset = phpToAsset(amountPhp, rate);
      if (own) await assertOwnWalletFunds(own, asset, amountAsset, STELLAR_BASE_FEE_XLM);
      else await assertFundsAvailable(wallet, asset, amountAsset, STELLAR_BASE_FEE_XLM);
      options.push({ asset, amountAsset, available: await heldAmount(paying, asset) });
    } catch {
      // Too little of it, no rate for it, or a balance that cannot be read: not
      // one to offer. Quoting it would say why.
    }
  }
  return options;
}

async function assertMerchantPayable(merchantId: string): Promise<void> {
  const merchant = await db.merchant.findUnique({ where: { id: merchantId } });
  if (!merchant || merchant.status !== "ACTIVE")
    throw notFound("merchant not available for payment");
}

export async function createQuote(input: CreateQuoteInput): Promise<CreateQuoteResult> {
  if (
    !input.amountPhp.isFinite() ||
    !input.amountPhp.greaterThan(0) ||
    input.amountPhp.decimalPlaces() > 2
  ) {
    throw badRequest("Amount must be a positive peso amount with at most 2 decimal places.");
  }
  const asset: PaymentAsset = input.asset ?? "XLM";
  assertAssetEnabled(asset); // gated behind PAYMENT_ASSETS
  await assertWithinPilotLimits(db, input);

  if (input.merchantId !== null) await assertMerchantPayable(input.merchantId);

  assertWithinPayoutLimit(input.amountPhp);

  const { wallet, own } = await payingWallet(input.payerId);

  // A price source refusing to quote (AppError) is final; only transient
  // failures are worth retrying.
  const quote = await withRetry(
    () => rail.getQuote({ sell: asset, buy: "PHP", phpAmount: input.amountPhp }),
    { label: "rail.getQuote", isRetryable: (err) => !(err instanceof AppError) },
  );
  const rate = quote.rate;
  // Computed here rather than taken from the rail: ROUND_UP at 7dp means the
  // payer always covers the merchant's full PHP amount, whatever the rail rounds.
  const amountAsset = phpToAsset(input.amountPhp, rate);

  // Refuse here, before the payer confirms, rather than fail on-chain later.
  const preflight = await resolveSettlementRoute({
    asset,
    amount: amountAsset,
    payerPublicKey: own ?? wallet.stellarPublicKey,
  });
  if (!preflight.ok) {
    const ownRefused = own && ownWalletRouteRefused(asset, preflight.reason);
    if (ownRefused) {
      throw await offerHeypayWallet(ownRefused, wallet, input.amountPhp, asset, amountAsset);
    }
    throw routeRefused(asset, preflight.reason);
  }
  // The settle job delivers the payer's own asset and nothing else. A converting
  // route means the treasury cannot hold that asset, so there is no way to settle.
  if (preflight.route.mode !== "direct") throw routeRefused(asset, "destination_no_trustline");

  const networkFeeXlm = STELLAR_BASE_FEE_XLM;
  if (own) {
    await assertOwnWalletFunds(own, asset, amountAsset, networkFeeXlm).catch(async (err) => {
      throw await offerHeypayWallet(err, wallet, input.amountPhp, asset, amountAsset);
    });
  } else {
    await assertFundsAvailable(wallet, asset, amountAsset, networkFeeXlm);
  }

  const payment = await db.$transaction(async (tx) => {
    await tx.exchangeRateSnapshot.create({
      data: { pair: `${asset}PHP`, rate: rate.toFixed(8), source: quote.source },
    });
    const p = await tx.payment.create({
      data: {
        reference: newPaymentReference(),
        payerId: input.payerId,
        merchantId: input.merchantId,
        ...(input.merchantId === null && {
          qrphRaw: input.qrphRaw,
          payeeName: input.payeeName,
          payeeCity: input.payeeCity,
        }),
        checkoutId: input.checkoutId,
        asset,
        amountPhp: input.amountPhp.toFixed(2),
        quotedRate: rate.toFixed(8),
        amountAsset: amountAsset.toFixed(7),
        settlementAsset: asset,
        networkFeeXlm: networkFeeXlm.toFixed(7),
        status: "QUOTED",
        quoteExpiresAt: quote.expiresAt,
      },
    });
    await tx.paymentEvent.create({
      data: {
        paymentId: p.id,
        fromStatus: "CREATED",
        toStatus: "QUOTED",
        detail: {
          asset,
          rate: rate.toFixed(8),
          rateSource: quote.source,
          ...(preflight.escrowId && { escrowId: preflight.escrowId }),
        },
      },
    });
    return p;
  });

  return {
    paymentId: payment.id,
    reference: payment.reference,
    asset,
    amountPhp: input.amountPhp,
    rate,
    amountAsset,
    networkFeeXlm,
    settlementAsset: asset,
    quoteExpiresAt: quote.expiresAt,
  };
}

/**
 * A refusal of the payer's own wallet, with the asset their HeyPay wallet could
 * pay in when there is one, so the payer can switch to it. Any other error is
 * returned as it is.
 */
async function offerHeypayWallet(
  err: unknown,
  wallet: { id: string; stellarPublicKey: string },
  amountPhp: Decimal,
  asset: PaymentAsset,
  amountAsset: Decimal,
): Promise<unknown> {
  if (!(err instanceof AppError) || !isOwnWalletRefusal(err.details as PaymentRefusal)) return err;
  const heypayAsset = await heypayPayableAsset(wallet, amountPhp, asset, amountAsset);
  if (!heypayAsset) return err;
  return new AppError(err.code, err.message, err.status, {
    ...(err.details as object),
    heypayAsset,
  });
}

/**
 * An enabled asset the payer's HeyPay wallet could pay `amountPhp` in, or
 * undefined when it can pay in none. `firstAsset` is tried first, at the amount
 * already quoted for it. A check that fails counts as not payable, so this never
 * hides why the payer's own wallet was refused.
 */
async function heypayPayableAsset(
  wallet: { id: string; stellarPublicKey: string },
  amountPhp: Decimal,
  firstAsset: PaymentAsset,
  firstAmountAsset: Decimal,
): Promise<PaymentAsset | undefined> {
  const assets = [firstAsset, ...enabledAssets().filter((a) => a !== firstAsset)];
  for (const asset of assets) {
    try {
      const amountAsset =
        asset === firstAsset
          ? firstAmountAsset
          : phpToAsset(
              amountPhp,
              (await rail.getQuote({ sell: asset, buy: "PHP", phpAmount: amountPhp })).rate,
            );
      const preflight = await resolveSettlementRoute({
        asset,
        amount: amountAsset,
        payerPublicKey: wallet.stellarPublicKey,
      });
      if (!preflight.ok || preflight.route.mode !== "direct") continue;
      await assertFundsAvailable(wallet, asset, amountAsset, STELLAR_BASE_FEE_XLM);
      return asset;
    } catch {
      // Too little of it, no rate for it, or a balance that cannot be read.
    }
  }
  return undefined;
}

/**
 * The route refusals that come down to the wrong asset: what would hold the
 * payment, what the payer has, or what the treasury takes is not the asset
 * being paid. The payer reads one message for all of them.
 */
const MISMATCH_CAUSE: Partial<Record<RouteRefusal, AssetMismatchCause>> = {
  escrow_holds_other_asset: "escrow",
  payer_other_issuer: "payer_issuer",
  destination_no_trustline: "destination",
};

/** The route refusals the payer can do nothing about but pick another asset or wait. */
type OutageRefusal = "no_escrow" | "destination_no_trustline" | "no_dex_path";

/** Why a payment cannot settle, as the payer reads it on the confirm screen. */
const ROUTE_REFUSAL_MESSAGE: Record<OutageRefusal, (asset: PaymentAsset) => string> = {
  no_escrow: (asset) => `HeyPay cannot hold ${asset} payments in escrow right now.`,
  destination_no_trustline: (asset) => `HeyPay cannot receive ${asset} payments right now.`,
  no_dex_path: (asset) =>
    `${asset} cannot be converted for this amount right now. Try a smaller amount or another asset.`,
};

function routeRefused(asset: PaymentAsset, reason: RouteRefusal): AppError {
  if (reason === "payer_no_trustline") return paymentRefused(reason, asset);
  const cause = MISMATCH_CAUSE[reason];
  // A treasury that cannot take XLM is an outage, not a mismatch: every account
  // takes XLM, and there is no other asset to send the payer to.
  const outage = reason === "destination_no_trustline" && !isIssuedAsset(asset);
  if (cause && !outage) return paymentRefused("asset_mismatch", asset, {}, cause);
  return badRequest(ROUTE_REFUSAL_MESSAGE[reason as OutageRefusal](asset), { asset, reason });
}

/** An enabled issued asset the wallet holds some of, or undefined when it holds none. */
async function heldIssuedAsset(walletId: string): Promise<PaymentAsset | undefined> {
  for (const asset of enabledAssets().filter(isIssuedAsset)) {
    const { available } = await getAssetBalance(db, walletId, asset);
    if (available.greaterThan(0)) return asset;
  }
  return undefined;
}

/**
 * A payment spends two balances when funded by an issued asset: `amountAsset` of
 * that asset, plus the XLM network fee. For XLM both legs come out of the same
 * balance and must be checked as one total.
 */
async function assertFundsAvailable(
  wallet: { id: string; stellarPublicKey: string },
  asset: PaymentAsset,
  amountAsset: Decimal,
  networkFeeXlm: Decimal,
): Promise<void> {
  const walletId = wallet.id;
  // An escrowed payment also pays the deposit's Soroban resource fee, in XLM
  // whatever the asset. It is only known once the deposit lands; require the
  // estimate so the deposit cannot fail for want of it.
  const escrowFee = escrowAppliesTo(asset) ? escrowFeeEstimateXlm() : dec("0");
  const xlmFees = networkFeeXlm.plus(escrowFee);
  // The network keeps a minimum XLM balance in every account and lets nothing
  // spend it, so only the XLM above it can pay. If the chain cannot be read,
  // nothing counts as locked and the network has the last word.
  const lockedXlm = await walletService.lockedXlm(wallet.stellarPublicKey).catch(() => dec("0"));
  const spendable = (xlm: { available: Decimal }) => Decimal.max(xlm.available.minus(lockedXlm), 0);

  if (!isIssuedAsset(asset)) {
    const xlm = await getAssetBalance(db, walletId, asset);
    const available = spendable(xlm);
    const required = amountAsset.plus(xlmFees);
    if (available.lessThan(required)) {
      // A payment starts in XLM, so this is where a payer who keeps their money
      // in USDC is turned away. Offer them the asset they do hold.
      const held = await heldIssuedAsset(walletId);
      const missingXlm = required.plus(lockedXlm).minus(xlm.available);
      const amounts = { available, required, lockedXlm, missingXlm };
      throw paymentRefused("insufficient_balance", asset, amounts, undefined, held);
    }
    return;
  }

  const [assetBalance, xlmBalance] = await Promise.all([
    getAssetBalance(db, walletId, asset),
    getAssetBalance(db, walletId, "XLM"),
  ]);
  if (assetBalance.available.lessThan(amountAsset)) {
    // The wallet may hold plenty of "USDC" from another issuer. That is a
    // different asset, so adding more of HeyPay's is not what the payer is told.
    // If the chain cannot be read, the short balance is still the answer.
    const lookalike = await walletService
      .holdsOtherIssuer(wallet.stellarPublicKey, asset)
      .catch(() => false);
    if (lookalike) throw paymentRefused("asset_mismatch", asset, {}, "payer_issuer");
    throw paymentRefused("insufficient_balance", asset, {
      available: assetBalance.available,
      required: amountAsset,
    });
  }
  const spendableXlm = spendable(xlmBalance);
  if (spendableXlm.lessThan(xlmFees)) {
    throw paymentRefused("insufficient_fee", asset, {
      availableXlm: spendableXlm,
      requiredXlm: xlmFees,
      lockedXlm,
    });
  }
}
