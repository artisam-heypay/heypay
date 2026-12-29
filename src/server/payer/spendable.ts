// src/server/payer/spendable.ts
//
// Whether a HeyPay wallet can let go of an amount and pay the network fee: one
// answer for everything its owner can do with the balance, a swap or a send.
import "server-only";
import { isIssuedAsset, type PaymentAsset } from "@/lib/assets";
import { conflict } from "@/lib/errors";
import { Decimal } from "@/lib/money";
import { getAssetBalance } from "@/server/wallet/balances";

/**
 * Refuses with a 409 (`insufficient_balance` or `insufficient_fee`) when the
 * wallet cannot cover `amount` and the fee. The network keeps `lockedXlm` in
 * every account and refuses a transaction that would dip into it only after
 * charging the fee, so that is refused here first, with the most that can go.
 */
export async function assertSpendable(
  client: Parameters<typeof getAssetBalance>[0],
  walletId: string,
  spend: {
    asset: PaymentAsset;
    amount: Decimal;
    feeXlm: Decimal;
    lockedXlm: Decimal;
    /** What the payer is doing, for the message. */
    to: "swap" | "send";
  },
): Promise<void> {
  const { asset, amount, feeXlm, lockedXlm, to } = spend;
  const xlm = await getAssetBalance(client, walletId, "XLM");
  const spendableXlm = Decimal.max(xlm.available.minus(lockedXlm), 0);
  if (!isIssuedAsset(asset)) {
    const max = Decimal.max(spendableXlm.minus(feeXlm), 0);
    if (amount.lessThanOrEqualTo(max)) return;
    throw conflict(
      `Not enough XLM. You can ${to} up to ${max.toFixed(7)} XLM; ` +
        `${lockedXlm.toFixed(1)} XLM stays in your wallet as the network's minimum balance.`,
      {
        reason: "insufficient_balance",
        asset,
        max: max.toFixed(7),
        lockedXlm: lockedXlm.toFixed(7),
      },
    );
  }
  const { available } = await getAssetBalance(client, walletId, asset);
  if (amount.greaterThan(available)) {
    throw conflict(`Not enough ${asset}. You can ${to} up to ${available.toFixed(7)} ${asset}.`, {
      reason: "insufficient_balance",
      asset,
      max: available.toFixed(7),
    });
  }
  if (spendableXlm.lessThan(feeXlm)) {
    throw conflict(`Not enough XLM for the network fee. Add about ${feeXlm.toFixed(7)} XLM.`, {
      reason: "insufficient_fee",
      requiredXlm: feeXlm.toFixed(7),
    });
  }
}
