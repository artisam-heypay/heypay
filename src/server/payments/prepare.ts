// src/server/payments/prepare.ts
//
// For a payer who signs with their own wallet: says what the escrow deposit for
// a quoted payment must be, so the payer's browser can build it and their
// wallet can sign it. HeyPay builds and signs nothing here, and holds no key
// that could. Every value comes from the payment itself, so the signed
// transaction that comes back can be checked against the same payment.
import "server-only";
import { db } from "@/server/db";
import { dec } from "@/lib/money";
import { conflict, forbidden, notFound, type AppError } from "@/lib/errors";
import type { PayingWalletChange } from "@/lib/payment-refusal";
import type { EscrowDepositInstructions } from "@/lib/client/escrow-deposit";
import { escrowAppliesTo, escrowContractId } from "@/server/stellar/escrow-config";
import { escrowHoldsAsset, escrowJobId, toStroops } from "@/server/stellar/escrow";
import { getNetworkPassphrase } from "@/server/stellar/horizon";
import { walletService } from "@/server/stellar/wallet";
import { payableCheckout } from "@/server/merchant/checkouts";
import { assertTakesPayments } from "@/server/merchant/review";
import { ownWalletAccount } from "@/server/wallet/external";
import { ownWalletCannotHold } from "./own-wallet";
import { assertWithinPilotLimits } from "./pilot-limits";

// Long enough to read and approve the payment in the wallet, and no longer: a
// deposit left valid is one the payer could still send much later.
export const DEPOSIT_VALID_SECONDS = 120;

/**
 * What a payer on the custodial wallet is told when they ask to sign a payment
 * themselves. The reason lets a confirm screen drawn for their own wallet (they
 * switched back after opening it) fall back to the HeyPay wallet.
 */
export function heypayWalletPays(): AppError {
  return conflict("This payment is paid from your HeyPay wallet.", {
    reason: "heypay_wallet_pays" satisfies PayingWalletChange,
  });
}

export async function prepareEscrowDeposit(input: {
  paymentId: string;
  payerId: string;
}): Promise<EscrowDepositInstructions> {
  const payment = await db.payment.findUnique({
    where: { id: input.paymentId },
    include: {
      merchant: { select: { status: true } },
      payer: { select: { walletMode: true, externalPublicKey: true } },
    },
  });
  if (!payment) throw notFound("payment not found");
  if (payment.payerId !== input.payerId) throw forbidden("not your payment");

  // Only a payer who chose their own wallet signs anything themselves.
  const from = ownWalletAccount(payment.payer);
  if (!from) throw heypayWalletPays();

  if (payment.status !== "QUOTED") {
    throw conflict(`cannot prepare payment in status ${payment.status}`);
  }
  const quoteExpiresAt = payment.quoteExpiresAt?.getTime() ?? 0;
  if (quoteExpiresAt < Date.now()) throw conflict("quote expired; please re-quote");
  assertTakesPayments(payment.merchant);
  // Before the payer is asked to sign: a signed deposit is one they could send themselves.
  await assertWithinPilotLimits(db, {
    payerId: payment.payerId,
    amountPhp: dec(payment.amountPhp.toString()),
  });
  if (payment.checkoutId) await payableCheckout(payment.checkoutId);

  const asset = payment.asset;
  const contractId = escrowContractId(asset);
  if (!escrowAppliesTo(asset) || !contractId || !(await escrowHoldsAsset(asset))) {
    throw conflict(`HeyPay cannot hold ${asset} payments in escrow right now.`);
  }
  // The account pays from its own balance, so it has to exist on this network
  // and, for an issued asset, hold a line to it.
  if (!(await walletService.canReceive(from, asset))) throw ownWalletCannotHold(asset);

  // The payer's browser asks this server to simulate the deposit.
  const rpcUrl = process.env.SOROBAN_RPC_URL;
  if (!rpcUrl) throw new Error("SOROBAN_RPC_URL is not set");

  // The deposit is never valid past the quote: its rate is only promised until
  // then. Worked out last, so the checks above do not eat into it. Whole
  // seconds, as the network counts them.
  const now = Date.now();
  const validUntil =
    Math.floor(Math.min(now + DEPOSIT_VALID_SECONDS * 1000, quoteExpiresAt) / 1000) * 1000;
  if (validUntil - now < 1000) throw conflict("quote expired; please re-quote");

  return {
    paymentId: payment.id,
    contractId,
    jobId: escrowJobId(payment.id).toString("hex"),
    from,
    // The quoted amount and nothing on top: the payer's wallet pays the network
    // fee itself, as the transaction's source.
    amount: toStroops(dec(payment.amountAsset.toString())).toString(),
    networkPassphrase: getNetworkPassphrase(),
    rpcUrl,
    validUntil: new Date(validUntil).toISOString(),
  };
}
