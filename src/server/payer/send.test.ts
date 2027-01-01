import { randomUUID } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makePayer, resetDb } from "../../../tests/helpers/db";
import { makeFakeRedis } from "../../../tests/helpers/fake-redis";
import { AppError } from "@/lib/errors";
import { dec } from "@/lib/money";
import { db } from "@/server/db";

vi.mock("@/server/redis", () => ({ redis: makeFakeRedis() }));

const { inspectAccount, lockedXlm, submit, transferOutcome, listIncomingPayments, nextHash } =
  vi.hoisted(() => ({
    inspectAccount: vi.fn(),
    lockedXlm: vi.fn(),
    submit: vi.fn(),
    transferOutcome: vi.fn(),
    listIncomingPayments: vi.fn(),
    /** The hash the next transaction is signed with. */
    nextHash: vi.fn(),
  }));
vi.mock("@/server/stellar/wallet", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/stellar/wallet")>()),
  walletService: {
    inspectAccount: (pk: string) => inspectAccount(pk),
    lockedXlm: (pk: string) => lockedXlm(pk),
    // As the real one does: the hash is handed over before anything is sent.
    transfer: async ({ beforeSend, ...input }: { beforeSend: (h: string) => Promise<void> }) => {
      const txHash = nextHash();
      await beforeSend(txHash);
      return { txHash, ...(await submit(input)) };
    },
    transferOutcome: (txHash: string, sentBy: Date) => transferOutcome(txHash, sentBy),
    listIncomingPayments: (...args: unknown[]) => listIncomingPayments(...args),
    getBalances: async () => [],
  },
}));

import { syncWalletDeposits } from "@/server/queue/jobs/deposit-poller";
import { TxOutcomeUnknownError } from "@/server/stellar/wallet";
import {
  executeSend,
  getPayerTransfers,
  planSend,
  resolveUnconfirmedTransfers,
  sendable,
  type SendInput,
  sendsAvailable,
} from "./send";

const HASH = "a".repeat(64);
const FEE = "0.0000100";
const DEST = Keypair.random().publicKey();
const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

const landed = { ok: true, feeXlm: dec(FEE), failure: null };
const failedThere = { ok: false, feeXlm: dec(FEE), failure: "op_no_trust" };
const lost = () => {
  submit.mockImplementation(async () => {
    throw new TxOutcomeUnknownError(HASH, new Error("timeout"));
  });
};
/** An account that is on the network, trusting USDC unless said otherwise. */
const account = (over: { exists?: boolean; memoRequired?: boolean; usdc?: boolean } = {}) => {
  const { exists = true, memoRequired = false, usdc = true } = over;
  return { exists, memoRequired, accepts: (a: string) => exists && (a === "XLM" || usdc) };
};

const details = (over: Partial<SendInput> = {}): SendInput => ({
  asset: "XLM",
  amount: dec("10"),
  destination: DEST,
  memo: null,
  ...over,
});
const send = (userId: string, over: Partial<SendInput> = {}, requestId: string = randomUUID()) =>
  executeSend({ userId, requestId, ...details(over) });

/** The error of a call that must be refused, with its `reason`. */
async function refusal(call: Promise<unknown>): Promise<{ status: number; reason?: string }> {
  const err = await call.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AppError);
  const app = err as AppError;
  return { status: app.status, reason: (app.details as { reason?: string } | undefined)?.reason };
}

async function balancesOf(walletId: string) {
  const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: walletId } });
  const usdc = await db.walletBalance.findUnique({
    where: { walletId_asset: { walletId, asset: "USDC" } },
  });
  return {
    xlm: w.cachedXlmBalance.toFixed(7),
    xlmHeld: w.reservedXlm.toFixed(7),
    usdc: usdc?.cached.toFixed(7) ?? "0.0000000",
    usdcHeld: usdc?.reserved.toFixed(7) ?? "0.0000000",
  };
}

async function ledger(walletId: string) {
  const rows = await db.walletTransaction.findMany({ where: { walletId }, orderBy: { id: "asc" } });
  return rows.map((r) => ({
    type: r.type,
    asset: r.asset,
    amount: r.amount.toFixed(7),
    balanceAfter: r.balanceAfter.toFixed(7),
    hash: r.stellarTxHash,
    memo: r.memo,
  }));
}

const audits = (action: string) => db.auditLog.findMany({ where: { action } });

beforeEach(async () => {
  await resetDb();
  vi.resetAllMocks();
  vi.stubEnv("PAYMENT_ASSETS", "XLM,USDC");
  inspectAccount.mockResolvedValue(account());
  lockedXlm.mockResolvedValue(dec("1.5"));
  submit.mockResolvedValue(landed);
  nextHash.mockReturnValue(HASH);
});
afterEach(() => vi.unstubAllEnvs());

describe("executeSend", () => {
  it("sends XLM and records the amount and the fee, neither claiming the hash", async () => {
    const { user, wallet } = await makePayer({ cachedXlm: "100.0000000" });
    const out = await send(user.id, { memo: { type: "id", value: "42" } });

    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith({
      encryptedSecret: wallet.encryptedSecret,
      destination: DEST,
      createAccount: false,
      asset: "XLM",
      amount: dec("10"),
      memo: { type: "id", value: "42" },
      feeXlm: dec(FEE),
    });
    expect(out).toMatchObject({ txHash: HASH, asset: "XLM", destination: DEST });
    expect(await balancesOf(wallet.id)).toMatchObject({ xlm: "89.9999900", xlmHeld: "0.0000000" });
    expect(await ledger(wallet.id)).toEqual([
      {
        type: "TRANSFER",
        asset: "XLM",
        amount: "-10.0000000",
        balanceAfter: "90.0000000",
        hash: null,
        memo: `send ${HASH}`,
      },
      {
        type: "TRANSFER",
        asset: "XLM",
        amount: `-${FEE}`,
        balanceAfter: "89.9999900",
        hash: null,
        memo: `send ${HASH} network fee`,
      },
    ]);
    const row = await db.walletTransfer.findUniqueOrThrow({ where: { txHash: HASH } });
    expect(row).toMatchObject({ outcome: "sent", memoType: "id", memo: "42" });
    expect(row.feeXlm?.toFixed(7)).toBe(FEE);
    const [logged, ...more] = await audits("wallet.send");
    expect(more).toEqual([]);
    expect(logged).toMatchObject({
      actorId: user.id,
      metadata: { asset: "XLM", amount: "10.0000000", destination: DEST, txHash: HASH },
    });
  });

  it("sends all of the USDC, and pays the fee in XLM", async () => {
    const { user, wallet } = await makePayer({
      cachedXlm: "5.0000000",
      assets: { USDC: { cached: "2.0000000" } },
    });
    await send(user.id, { asset: "USDC", amount: dec("2") });
    expect(await balancesOf(wallet.id)).toEqual({
      xlm: "4.9999900",
      xlmHeld: "0.0000000",
      usdc: "0.0000000",
      usdcHeld: "0.0000000",
    });
    expect((await ledger(wallet.id)).map((e) => [e.asset, e.amount, e.balanceAfter])).toEqual([
      ["USDC", "-2.0000000", "0.0000000"],
      ["XLM", `-${FEE}`, "4.9999900"],
    ]);
  });

  it("opens the account of an address that is new on Stellar", async () => {
    const { user, wallet } = await makePayer({ cachedXlm: "100.0000000" });
    inspectAccount.mockResolvedValue(account({ exists: false }));
    await send(user.id, { amount: dec("1") });
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ createAccount: true }));
    expect((await balancesOf(wallet.id)).xlm).toBe("98.9999900");
  });

  it("holds the amount and the fee while the transaction is out, beside another payment's hold", async () => {
    const { user, wallet } = await makePayer({
      cachedXlm: "100.0000000",
      reservedXlm: "5.0000000",
    });
    let during: Awaited<ReturnType<typeof balancesOf>> | null = null;
    submit.mockImplementation(async () => {
      during = await balancesOf(wallet.id);
      return landed;
    });
    await send(user.id);
    expect(during).toMatchObject({ xlm: "100.0000000", xlmHeld: "15.0000100" });
    expect((await balancesOf(wallet.id)).xlmHeld).toBe("5.0000000");
  });

  it("charges only the fee when a ledger took the send and it failed there", async () => {
    const { user, wallet } = await makePayer({
      cachedXlm: "100.0000000",
      assets: { USDC: { cached: "2.0000000" } },
    });
    submit.mockResolvedValue(failedThere);
    const err = await send(user.id, { asset: "USDC", amount: dec("2") }).catch((e) => e);
    expect(err).toMatchObject({
      status: 409,
      details: { reason: "failed", code: "op_no_trust", txHash: HASH },
    });
    expect(await balancesOf(wallet.id)).toEqual({
      xlm: "99.9999900",
      xlmHeld: "0.0000000",
      usdc: "2.0000000",
      usdcHeld: "0.0000000",
    });
    expect((await ledger(wallet.id)).map((e) => [e.asset, e.amount, e.memo])).toEqual([
      ["XLM", `-${FEE}`, `send ${HASH} network fee`],
    ]);
    expect(await audits("wallet.send")).toEqual([]);
    expect((await getPayerTransfers(user.id, { limit: 10 })).items).toEqual([]);
  });

  it("frees the holds and records nothing when no ledger took it", async () => {
    const { user, wallet } = await makePayer({ cachedXlm: "100.0000000" });
    submit.mockRejectedValue(new Error("Stellar rejected the transaction (tx_bad_seq)"));
    expect(await refusal(send(user.id))).toEqual({ status: 409, reason: "failed" });
    expect(await balancesOf(wallet.id)).toMatchObject({ xlm: "100.0000000", xlmHeld: "0.0000000" });
    expect(await ledger(wallet.id)).toEqual([]);
  });

  it("does not spend what a payment is setting aside at the same moment", async () => {
    const { user, wallet } = await makePayer({ cachedXlm: "100.0000000" });
    // Set aside after the first look at the balance, before the hold.
    nextHash.mockImplementation(() => HASH);
    inspectAccount.mockResolvedValue(account());
    const real = db.$transaction.bind(db) as (fn: unknown) => Promise<unknown>;
    const late = vi.spyOn(db, "$transaction").mockImplementationOnce((async (fn: unknown) => {
      await db.custodialWallet.update({ where: { id: wallet.id }, data: { reservedXlm: "95" } });
      return real(fn);
    }) as never);
    expect(await refusal(send(user.id))).toMatchObject({ reason: "insufficient_balance" });
    late.mockRestore();
    expect(submit).not.toHaveBeenCalled();
    expect((await balancesOf(wallet.id)).xlmHeld).toBe("95.0000000");
    expect(await db.walletTransfer.count()).toBe(0);
  });
});

describe("what refuses a send before money moves", () => {
  const usdc = { asset: "USDC", amount: dec("1") } as const;

  it.each([
    ["the asset's own issuer", { ...usdc, destination: USDC_ISSUER }, account(), "asset_issuer"],
    ["USDC to no account", usdc, account({ exists: false }), "account_missing"],
    [
      "less than 1 XLM to no account",
      { amount: dec("0.9999999") },
      account({ exists: false }),
      "account_missing",
    ],
    ["USDC with no trustline", usdc, account({ usdc: false }), "destination_no_trustline"],
    ["a missing memo", {}, account({ memoRequired: true }), "memo_required"],
    ["more XLM than it can let go of", { amount: dec("8.5") }, account(), "insufficient_balance"],
    ["more USDC than it has", { ...usdc, amount: dec("2.1") }, account(), "insufficient_balance"],
  ] as const)("%s", async (_name, over, destination, reason) => {
    const { user, wallet } = await makePayer({
      cachedXlm: "10.0000000",
      assets: { USDC: { cached: "2.0000000" } },
    });
    inspectAccount.mockResolvedValue(destination);
    expect(await refusal(planSend({ userId: user.id, ...details(over) }))).toEqual({
      status: 409,
      reason,
    });
    expect(await refusal(send(user.id, over))).toEqual({ status: 409, reason });
    expect(submit).not.toHaveBeenCalled();
    expect(await db.walletTransfer.count()).toBe(0);
    expect((await balancesOf(wallet.id)).xlmHeld).toBe("0.0000000");
  });

  it("the payer's own address", async () => {
    const { user, wallet } = await makePayer();
    expect(await refusal(send(user.id, { destination: wallet.stellarPublicKey }))).toMatchObject({
      reason: "own_address",
    });
  });

  it("no XLM left for the fee, though the USDC is there", async () => {
    const { user } = await makePayer({
      cachedXlm: "1.5000000", // all of it locked by the network
      assets: { USDC: { cached: "2.0000000" } },
    });
    expect(await refusal(send(user.id, usdc))).toMatchObject({ reason: "insufficient_fee" });
  });

  it("the kill switch, and only the word false throws it", async () => {
    const { user } = await makePayer({ cachedXlm: "100.0000000" });
    vi.stubEnv("WALLET_SEND_ENABLED", "false");
    expect((await refusal(planSend({ userId: user.id, ...details() }))).status).toBe(400);
    expect((await refusal(send(user.id))).status).toBe(400);
    expect(submit).not.toHaveBeenCalled();
    for (const typed of ["False", "FALSE", " false ", '"false"', "'false'\n"]) {
      vi.stubEnv("WALLET_SEND_ENABLED", typed);
      expect(sendsAvailable(), typed).toBe(false);
    }
    for (const typed of ["true", "0", "falsey"]) {
      vi.stubEnv("WALLET_SEND_ENABLED", typed);
      expect(sendsAvailable(), typed).toBe(true);
    }
    vi.stubEnv("WALLET_SEND_ENABLED", "");
    await expect(send(user.id)).resolves.toMatchObject({ txHash: HASH });
  });

  it("nothing: a send with the memo asked for, and the plan says what it would do", async () => {
    const { user } = await makePayer({ cachedXlm: "10.0000000" });
    inspectAccount.mockResolvedValue(account({ memoRequired: true }));
    const memo = { type: "text", value: "ana" } as const;
    const plan = await planSend({ userId: user.id, ...details({ amount: dec("8"), memo }) });
    expect(plan).toMatchObject({ opensAccount: false, memo });
    expect(plan.feeXlm.toFixed(7)).toBe(FEE);
    inspectAccount.mockResolvedValue(account({ exists: false }));
    const opening = await planSend({ userId: user.id, ...details({ amount: dec("8") }) });
    expect(opening.opensAccount).toBe(true);
  });
});

describe("the same request twice", () => {
  const ID = "0b7e7f0e-6f5c-4f0e-9a53-0c3a4d6d9a11";
  beforeEach(() => {
    let n = 0;
    nextHash.mockImplementation(() => (n++).toString(16).padStart(64, "0"));
  });

  it("gives the first answer again and sends nothing", async () => {
    const { user, wallet } = await makePayer({ cachedXlm: "100.0000000" });
    const first = await send(user.id, {}, ID);
    const second = await send(user.id, {}, ID);
    expect(second.txHash).toBe(first.txHash);
    expect(submit).toHaveBeenCalledTimes(1);
    expect((await balancesOf(wallet.id)).xlm).toBe("89.9999900");
    expect(await audits("wallet.send")).toHaveLength(1);
  });

  // The whole of the balance, too: the first one's hold must not read as "not enough".
  it.each(["10", "98.4999900"])("sends once when both ask at once for %s XLM", async (amount) => {
    const { user, wallet } = await makePayer({ cachedXlm: "100.0000000" });
    const both = await Promise.allSettled([
      send(user.id, { amount: dec(amount) }, ID),
      send(user.id, { amount: dec(amount) }, ID),
    ]);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(both.filter((r) => r.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
    for (const r of both) {
      if (r.status === "rejected") expect(r.reason.details.reason).toBe("in_progress");
    }
    expect(await db.walletTransfer.count()).toBe(1);
    expect(await balancesOf(wallet.id)).toMatchObject({
      xlm: dec("100").minus(amount).minus(FEE).toFixed(7),
      xlmHeld: "0.0000000",
    });
  });

  it("never refuses for good while the first is still getting ready", async () => {
    const { user } = await makePayer({ cachedXlm: "100.0000000" });
    const read = inspectAccount.getMockImplementation()!;
    // Asked again when Horizon is down, while the first reads the account.
    inspectAccount.mockImplementationOnce(async (...args: unknown[]) => {
      inspectAccount.mockRejectedValue(new Error("Horizon 504"));
      expect(await refusal(send(user.id, {}, ID))).toEqual({ status: 409, reason: "in_progress" });
      return read(...args);
    });
    await expect(send(user.id, {}, ID)).resolves.toMatchObject({ asset: "XLM" });
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("says not to send again while the first is still open", async () => {
    const { user, wallet } = await makePayer({ cachedXlm: "100.0000000" });
    lost();
    expect(await refusal(send(user.id, {}, ID))).toMatchObject({ reason: "unconfirmed" });
    submit.mockResolvedValue(landed);
    expect(await refusal(send(user.id, {}, ID))).toMatchObject({ reason: "unconfirmed" });
    expect(submit).toHaveBeenCalledTimes(1);
    expect((await balancesOf(wallet.id)).xlmHeld).toBe("10.0000100");
  });

  it("repeats that a send came to nothing", async () => {
    const { user } = await makePayer({ cachedXlm: "100.0000000" });
    for (const ending of [
      () => submit.mockResolvedValueOnce(failedThere),
      () => submit.mockRejectedValueOnce(new Error("tx_bad_seq")),
    ]) {
      submit.mockClear();
      ending();
      const id = randomUUID();
      for (let i = 0; i < 2; i++) {
        expect(await refusal(send(user.id, {}, id))).toMatchObject({ reason: "failed" });
      }
      expect(submit).toHaveBeenCalledTimes(1);
    }
  });

  it.each([
    ["amount", { amount: dec("11") }],
    ["address", { destination: Keypair.random().publicKey() }],
    ["asset", { asset: "USDC" }],
    ["memo", { memo: { type: "text", value: "x" } }],
  ] as const)("refuses it with another %s", async (_name, changed) => {
    const { user } = await makePayer({ cachedXlm: "100.0000000" });
    await send(user.id, {}, ID);
    expect(await refusal(send(user.id, changed, ID))).toEqual({
      status: 409,
      reason: "request_reused",
    });
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("is another request when another payer uses the same id", async () => {
    const [ana, ben] = [await makePayer(), await makePayer()];
    await send(ana.user.id, {}, ID);
    await send(ben.user.id, {}, ID);
    expect(submit).toHaveBeenCalledTimes(2);
  });
});

describe("a send nobody could confirm", () => {
  async function unconfirmed() {
    const made = await makePayer({
      cachedXlm: "100.0000000",
      assets: { USDC: { cached: "2.0000000" } },
    });
    lost();
    expect(await refusal(send(made.user.id, { asset: "USDC", amount: dec("2") }))).toEqual({
      status: 409,
      reason: "unconfirmed",
    });
    return made;
  }
  const row = () => db.walletTransfer.findUniqueOrThrow({ where: { txHash: HASH } });

  it("keeps its holds, and shows as still being checked", async () => {
    const { user, wallet } = await unconfirmed();
    expect(await balancesOf(wallet.id)).toEqual({
      xlm: "100.0000000",
      xlmHeld: FEE,
      usdc: "2.0000000",
      usdcHeld: "2.0000000",
    });
    const { items } = await getPayerTransfers(user.id, { limit: 10 });
    expect(items).toMatchObject([{ amount: "2.0000000 USDC", destination: DEST, txUrl: null }]);
  });

  it("is recorded once a ledger turns out to have it", async () => {
    const { user, wallet } = await unconfirmed();
    transferOutcome.mockResolvedValue({ state: "landed", result: { txHash: HASH, ...landed } });
    expect(await resolveUnconfirmedTransfers()).toEqual({ checked: 1, resolved: 1 });

    expect(transferOutcome).toHaveBeenCalledWith(HASH, (await row()).createdAt);
    expect(await balancesOf(wallet.id)).toEqual({
      xlm: "99.9999900",
      xlmHeld: "0.0000000",
      usdc: "0.0000000",
      usdcHeld: "0.0000000",
    });
    expect((await ledger(wallet.id)).map((e) => [e.asset, e.amount])).toEqual([
      ["USDC", "-2.0000000"],
      ["XLM", `-${FEE}`],
    ]);
    const { items } = await getPayerTransfers(user.id, { limit: 10 });
    expect(items[0]!.txUrl).toContain(HASH);
    expect(await audits("wallet.send")).toHaveLength(1);
    expect(await audits("wallet.send.unconfirmed.resolved")).toMatchObject([
      { target: wallet.id, metadata: { txHash: HASH, outcome: "sent" } },
    ]);
  });

  it("is charged its fee when a ledger took it and it failed", async () => {
    const { wallet } = await unconfirmed();
    transferOutcome.mockResolvedValue({
      state: "landed",
      result: { txHash: HASH, ...failedThere, failure: null },
    });
    await resolveUnconfirmedTransfers();
    expect((await row()).outcome).toBe("failed");
    expect(await balancesOf(wallet.id)).toEqual({
      xlm: "99.9999900",
      xlmHeld: "0.0000000",
      usdc: "2.0000000",
      usdcHeld: "0.0000000",
    });
  });

  it("has its holds freed, once, when no ledger can take it any more", async () => {
    const { wallet } = await unconfirmed();
    transferOutcome.mockResolvedValue({ state: "expired" });
    expect(await resolveUnconfirmedTransfers()).toEqual({ checked: 1, resolved: 1 });
    expect(await resolveUnconfirmedTransfers()).toEqual({ checked: 0, resolved: 0 });
    expect((await row()).outcome).toBe("expired");
    expect(await balancesOf(wallet.id)).toMatchObject({ usdcHeld: "0.0000000", usdc: "2.0000000" });
    expect(await ledger(wallet.id)).toEqual([]);
  });

  it("waits while a ledger could still take it, or Horizon cannot be read", async () => {
    const { wallet } = await unconfirmed();
    transferOutcome.mockResolvedValueOnce({ state: "pending" });
    transferOutcome.mockRejectedValueOnce(new Error("Horizon is down"));
    for (let i = 0; i < 2; i++) {
      expect(await resolveUnconfirmedTransfers()).toEqual({ checked: 1, resolved: 0 });
      expect((await row()).resolvedAt).toBeNull();
    }
    expect(await balancesOf(wallet.id)).toMatchObject({ usdcHeld: "2.0000000" });
  });

  it("is finished later when it went through but could not be written down", async () => {
    const { user, wallet } = await makePayer({ cachedXlm: "100.0000000" });
    const transaction = vi.spyOn(db, "$transaction");
    submit.mockImplementation(async () => {
      transaction.mockRejectedValueOnce(new Error("connection lost"));
      return landed;
    });
    expect(await refusal(send(user.id))).toMatchObject({ reason: "unconfirmed" });
    transaction.mockRestore();
    transferOutcome.mockResolvedValue({ state: "landed", result: { txHash: HASH, ...landed } });
    await resolveUnconfirmedTransfers();
    expect(await balancesOf(wallet.id)).toMatchObject({ xlm: "89.9999900", xlmHeld: "0.0000000" });
  });

  it("is not sent when its hold was saved and the reply was lost, and frees it later", async () => {
    const { user, wallet } = await makePayer({ cachedXlm: "100.0000000" });
    const run = db.$transaction.bind(db) as (fn: unknown) => Promise<unknown>;
    const reply = vi.spyOn(db, "$transaction").mockImplementationOnce((async (fn: unknown) => {
      await run(fn);
      throw new Error("connection lost after commit");
    }) as never);
    expect(await refusal(send(user.id))).toMatchObject({ reason: "unconfirmed" });
    reply.mockRestore();
    expect(submit).not.toHaveBeenCalled();
    expect((await balancesOf(wallet.id)).xlmHeld).toBe("10.0000100");
    transferOutcome.mockResolvedValue({ state: "expired" });
    await resolveUnconfirmedTransfers();
    expect((await balancesOf(wallet.id)).xlmHeld).toBe("0.0000000");
  });
});

describe("a send to another HeyPay wallet", () => {
  it("is recorded on both sides when the deposit there is seen first", async () => {
    const sender = await makePayer({ cachedXlm: "100.0000000" });
    const receiver = await makePayer({ cachedXlm: "1.0000000" });
    listIncomingPayments.mockResolvedValue({
      items: [
        {
          id: "op-1",
          asset: "XLM",
          amount: dec("10"),
          from: sender.wallet.stellarPublicKey,
          txHash: HASH,
          createdAt: new Date(),
        },
      ],
    });
    submit.mockImplementation(async () => {
      await syncWalletDeposits(receiver.wallet.id); // the poller is quicker than the reply
      return landed;
    });
    await send(sender.user.id, { destination: receiver.wallet.stellarPublicKey });

    expect((await balancesOf(sender.wallet.id)).xlm).toBe("89.9999900");
    expect((await balancesOf(receiver.wallet.id)).xlm).toBe("11.0000000");
    expect(await ledger(receiver.wallet.id)).toMatchObject([
      { type: "PREFUND_DEPOSIT", amount: "10.0000000", hash: HASH },
    ]);
    // Seen again, it is still one deposit.
    await syncWalletDeposits(receiver.wallet.id);
    expect((await balancesOf(receiver.wallet.id)).xlm).toBe("11.0000000");
  });
});

describe("sendable", () => {
  const max = async (userId: string) =>
    Object.fromEntries((await sendable(userId)).max.map((m) => [m.asset, m.amount.toFixed(7)]));

  it("is what is neither held, locked nor needed for the fee, and can all be sent", async () => {
    const { user, wallet } = await makePayer({
      cachedXlm: "100.0000000",
      reservedXlm: "5.0000000",
    });
    const limits = await max(user.id);
    expect(limits).toEqual({ XLM: "93.4999900", USDC: "0.0000000" });
    await send(user.id, { amount: dec(limits.XLM!) });
    expect((await balancesOf(wallet.id)).xlm).toBe("6.5000000"); // held and locked
  });

  it("keeps one more fee back while there is USDC, so that can follow", async () => {
    const { user } = await makePayer({
      cachedXlm: "10.0000000",
      assets: { USDC: { cached: "2.0000000" } },
    });
    nextHash.mockReturnValueOnce("b".repeat(64));
    const limits = await max(user.id);
    expect(limits).toEqual({ XLM: "8.4999800", USDC: "2.0000000" });
    await send(user.id, { amount: dec(limits.XLM!) });
    await send(user.id, { asset: "USDC", amount: dec(limits.USDC!) });
    expect(submit).toHaveBeenCalledTimes(2);
  });

  it("is never below zero", async () => {
    const { user } = await makePayer({ cachedXlm: "1.0000000" });
    expect((await max(user.id)).XLM).toBe("0.0000000");
  });
});

describe("getPayerTransfers", () => {
  it("pages through the payer's own sends, newest first", async () => {
    const { user } = await makePayer();
    const { user: stranger } = await makePayer();
    let n = 0;
    nextHash.mockImplementation(() => (n++).toString(16).padStart(64, "0"));
    for (const amount of ["1", "2", "3"]) await send(user.id, { amount: dec(amount) });
    await send(stranger.id, { amount: dec("9") });

    const first = await getPayerTransfers(user.id, { limit: 2 });
    expect(first.items.map((t) => t.amount)).toEqual(["3.0000000 XLM", "2.0000000 XLM"]);
    const second = await getPayerTransfers(user.id, { cursor: first.nextCursor, limit: 2 });
    expect(second.items.map((t) => t.amount)).toEqual(["1.0000000 XLM"]);
    expect(second.nextCursor).toBeUndefined();
  });
});
