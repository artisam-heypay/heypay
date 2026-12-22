// src/app/api/payments/[id]/cancel/route.ts
import { route, json } from "@/lib/http";
import { requireRole } from "@/server/auth/sessions";
import { assertSameOrigin } from "@/server/auth/csrf";
import { db } from "@/server/db";
import { dec } from "@/lib/money";
import { isIssuedAsset } from "@/lib/assets";
import { releaseAsset } from "@/server/wallet/balances";
import { applyTransition } from "@/server/payments/state-machine";
import { notFound, forbidden, conflict } from "@/lib/errors";

// Cancellable only before the crypto is submitted on-chain.
const CANCELLABLE = new Set(["CREATED", "QUOTED", "AUTHORIZED"]);

export const POST = route(async (req, ctx) => {
  assertSameOrigin(req);
  const user = await requireRole("PAYER");
  const payment = await db.payment.findUnique({
    where: { id: ctx.params.id! },
    include: { payer: { include: { wallet: true } } },
  });
  if (!payment) throw notFound("payment not found");
  if (payment.payerId !== user.id) throw forbidden("not your payment");
  if (!CANCELLABLE.has(payment.status))
    throw conflict(`cannot cancel payment in status ${payment.status}`);
  // Once a deposit is on its way the crypto may already be in the escrow. One the
  // payer signed is sent as it is accepted; for a HeyPay wallet the settle job
  // records the escrow job just before sending.
  if (payment.externalPublicKey || payment.escrowJobId)
    throw conflict("This payment's deposit has already been sent, so it can't be cancelled.");

  const updated = await db.$transaction(async (tx) => {
    if (payment.status === "AUTHORIZED" && payment.payer.wallet) {
      // Release the reservations held at confirm: the asset leg, plus — for an
      // issued asset — the separate XLM network-fee hold.
      const walletId = payment.payer.wallet.id;
      const amountAsset = dec(payment.amountAsset.toString());
      const networkFeeXlm = dec(payment.networkFeeXlm.toString());
      if (isIssuedAsset(payment.asset)) {
        await releaseAsset(tx, walletId, payment.asset, amountAsset);
        await releaseAsset(tx, walletId, "XLM", networkFeeXlm);
      } else {
        await releaseAsset(tx, walletId, payment.asset, amountAsset.plus(networkFeeXlm));
      }
    }
    // Called off, not failed: kept out of the failures admins look into.
    return applyTransition(
      tx,
      payment,
      "CANCELLED",
      { reason: "cancelled by payer" },
      // The settle job may have started sending since the payment was read above.
      { extraWhere: { escrowJobId: null } },
    );
  });
  return json({ status: updated.status });
});
