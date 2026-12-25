import { beforeEach, describe, expect, it } from "vitest";
import { makePayer, resetDb } from "../../../tests/helpers/db";
import { db } from "@/server/db";
import { dec } from "@/lib/money";
import type { TxClient } from "@/server/payments/state-machine";
import { creditAsset, debitAsset, getAssetBalance, releaseAsset, reserveAsset } from "./balances";

beforeEach(resetDb);

/** Runs both in transactions that are open at the same time. */
async function atOnce(
  a: (tx: TxClient) => Promise<unknown>,
  b: (tx: TxClient) => Promise<unknown>,
) {
  const run = (fn: (tx: TxClient) => Promise<unknown>) =>
    db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1`;
      await fn(tx);
      await new Promise((r) => setTimeout(r, 150));
    });
  await Promise.all([run(a), run(b)]);
}

describe.each(["XLM", "USDC"] as const)(
  "two changes to a %s balance at the same moment",
  (asset) => {
    async function wallet() {
      const { wallet } = await makePayer({
        cachedXlm: "100",
        reservedXlm: "20",
        assets: { USDC: { cached: "100", reserved: "20" } },
      });
      const read = async () => {
        const b = await getAssetBalance(db, wallet.id, asset);
        return [b.cached.toNumber(), b.reserved.toNumber()];
      };
      return { id: wallet.id, read };
    }

    it("keeps a deposit that lands while a payment is debited", async () => {
      const { id, read } = await wallet();
      await atOnce(
        (tx) => creditAsset(tx, id, asset, dec("50")),
        (tx) => debitAsset(tx, id, asset, dec("20")),
      );
      expect(await read()).toEqual([130, 0]);
    });

    it("keeps a new hold made while another is released", async () => {
      const { id, read } = await wallet();
      await atOnce(
        (tx) => reserveAsset(tx, id, asset, dec("30")),
        (tx) => releaseAsset(tx, id, asset, dec("20")),
      );
      expect(await read()).toEqual([100, 30]);
    });
  },
);
