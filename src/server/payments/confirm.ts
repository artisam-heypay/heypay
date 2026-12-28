// src/server/payments/confirm.ts
import "server-only";
import { PaymentStatus } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { dec, Decimal } from "@/lib/money";
import { isIssuedAsset } from "@/lib/assets";
import { conflict, forbidden, notFound } from "@/lib/errors";
import type { PayingWalletChange } from "@/lib/payment-refusal";
import { claimCheckout } from "@/server/merchant/checkouts";
import { assertTakesPayments, MERCHANT_TAKES_PAYMENTS } from "@/server/merchant/review";
import { getAssetBalance, lockWallet, reserveAsset } from "@/server/wallet/balances";
import { escrowAppliesTo, escrowFeeEstimateXlm } from "@/server/stellar/escrow-config";
import { walletService } from "@/server/stellar/wallet";
import { ownWalletAccount } from "@/server/wallet/external";
import { withIdempotencyKey } from "./idempotency";
import { claimWithinPilotLimits } from "./pilot-limits";
import { paymentRefused } from "./refusal";
import { applyTransition } from "./state-machine";
import { enqueueSettle } from "@/server/queue/queues";

export type ConfirmPaymentInput = { paymentId: string; payerId: string; idemKey: string };
export type ConfirmPaymentResult = { paymentId: string; status: PaymentStatus };

export async function confirmPayment(input: ConfirmPaymentInput): Promise<ConfirmPaymentResult> {
  // Scoped to the payer and the payment, so a key used twice never answers for another.
  const scope = `payment.confirm:${input.payerId}:${input.paymentId}`;
  return withIdempotencyKey(input.idemKey, scope, async () => {
    const payment = await db.payment.findUnique({
      where: { id: input.paymentId },
      include: { merchant: { select: { status: true } }, payer: { include: { wallet: true } } },
    });
    if (!payment) throw notFound("payment not found");
    if (payment.payerId !== input.payerId) throw forbidden("not your payment");

    if (payment.status !== "QUOTED") return alreadyDecided(payment);
    // A payer who chose their own wallet signs the escrow deposit themselves
    // (payments/signed.ts). The custodial wallet does not pay in their place.
    if (ownWalletAccount(payment.payer)) {
      throw conflict("You pay from your own wallet. Sign this payment in it.", {
        reason: "own_wallet_pays" satisfies PayingWalletChange,
      });
    }
    if (!payment.quoteExpiresAt || payment.quoteExpiresAt.getTime() < Date.now()) {
      throw conflict("quote expired; please re-quote");
    }

    assertTakesPayments(payment.merchant);

    const wallet = payment.payer.wallet;
    if (!wallet) throw conflict("payer wallet not found");

    const asset = payment.asset;
    const amountAsset = dec(payment.amountAsset.toString());
    const networkFeeXlm = dec(payment.networkFeeXlm.toString());
    // For XLM both legs are the same balance, so reserve them as one amount; for
    // an issued asset the fee is a separate XLM hold.
    const assetHold = isIssuedAsset(asset) ? amountAsset : amountAsset.plus(networkFeeXlm);
    // An escrow deposit's Soroban fee must still be there when it runs. It is not
    // reserved (its real size is debited once the deposit lands), only checked,
    // and it is XLM whatever the asset.
    const escrowFee = escrowAppliesTo(asset) ? escrowFeeEstimateXlm() : dec("0");
    // The network keeps a minimum XLM balance in every account and takes no fee
    // out of it. Read before the transaction, which must not wait on Horizon; if
    // the chain cannot be read, nothing counts as locked.
    const lockedXlm = await walletService.lockedXlm(wallet.stellarPublicKey).catch(() => dec("0"));

    const authorize = db.$transaction(async (tx) => {
      await claimWithinPilotLimits(tx, {
        payerId: payment.payerId,
        amountPhp: dec(payment.amountPhp.toString()),
      });
      await claimCheckout(tx, payment);
      await lockWallet(tx, wallet.id);
      const balance = await getAssetBalance(tx, wallet.id, asset);
      const needed = isIssuedAsset(asset) ? assetHold : assetHold.plus(escrowFee);
      const available = isIssuedAsset(asset)
        ? balance.available
        : Decimal.max(balance.available.minus(lockedXlm), 0);
      // Refused inside the transaction, before anything is held: a throw here
      // leaves no reservation behind.
      if (available.lessThan(needed)) {
        // A wallet that cannot hold the asset at all needs it turned on first.
        const reason =
          isIssuedAsset(asset) && !balance.canReceive
            ? "payer_no_trustline"
            : "insufficient_balance";
        throw paymentRefused(reason, asset, {
          available,
          required: needed,
          ...(!isIssuedAsset(asset) && {
            lockedXlm,
            missingXlm: needed.plus(lockedXlm).minus(balance.available),
          }),
        });
      }
      await reserveAsset(tx, wallet.id, asset, assetHold);

      if (isIssuedAsset(asset)) {
        const xlm = await getAssetBalance(tx, wallet.id, "XLM");
        const xlmFees = networkFeeXlm.plus(escrowFee);
        const spendableXlm = Decimal.max(xlm.available.minus(lockedXlm), 0);
        if (spendableXlm.lessThan(xlmFees)) {
          throw paymentRefused("insufficient_fee", asset, {
            availableXlm: spendableXlm,
            requiredXlm: xlmFees,
            lockedXlm,
          });
        }
        await reserveAsset(tx, wallet.id, "XLM", networkFeeXlm);
      }

      return applyTransition(
        tx,
        payment,
        "AUTHORIZED",
        {
          asset,
          reservedAsset: assetHold.toFixed(7),
          reservedXlmFee: isIssuedAsset(asset) ? networkFeeXlm.toFixed(7) : undefined,
        },
        { extraWhere: MERCHANT_TAKES_PAYMENTS },
      );
    });
    const updated = await authorize.catch(async (err: unknown) => {
      // The other half of a double tap may have confirmed it while this one
      // waited, and then this one's refusal is about a payment already made.
      const now = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
      if (now.status === "QUOTED") throw err;
      return now;
    });

    return alreadyDecided(updated);
  });
}

/**
 * The answer for a payment that is past its quote: where it is now. Asking again
 * (a double tap, a second tab, the Back button) is not a failure, and telling the
 * payer it was one makes them pay twice.
 */
async function alreadyDecided(payment: {
  id: string;
  status: PaymentStatus;
}): Promise<ConfirmPaymentResult> {
  // The request that authorized it may have stopped before queueing the job.
  if (payment.status === "AUTHORIZED") await enqueueSettle(payment.id);
  return { paymentId: payment.id, status: payment.status };
}
