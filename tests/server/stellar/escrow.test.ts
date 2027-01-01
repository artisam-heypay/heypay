import { createHash, randomBytes } from "node:crypto";
import {
  Account,
  Address,
  Keypair,
  SorobanDataBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
  type Transaction,
  type rpc,
} from "@stellar/stellar-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "@/lib/money";
import { __resetKeyringForTests, encryptSecret } from "@/server/crypto/envelope";
import {
  EscrowContractError,
  EscrowNotSentError,
  EscrowTxFailedError,
  __resetEscrowTokensForTests,
  __resetSorobanRpcForTests,
  createEscrowService,
  escrowCallMovedNothing,
  escrowFor,
  escrowHoldsAsset,
  escrowJobId,
  toStroops,
} from "@/server/stellar/escrow";

const PASSPHRASE = "Test SDF Network ; September 2015";
const CONTRACT_ID = "CDGIYVERJJ7JWIZBHNV3BYGKFOFHNTRAS4XW4KKV4ROTWQAGENI3LE5E";
const USDC_CONTRACT_ID = "CAR76EFULGIFGWV4UQIFP5J5GUSRUMBQ3CH4TY5GW4FJCXKDXNYI66EG";
// Stellar Asset Contracts on Testnet: native XLM, and Circle's testnet USDC.
const XLM_TOKEN = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const USDC_TOKEN = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const TX_HASH = "a".repeat(64);

const payer = Keypair.random();
const admin = Keypair.random();
const jobId = escrowJobId("payment-1");

let payerSecretEnc: string;
let adminSecretEnc: string;

beforeEach(() => {
  process.env.ENCRYPTION_MASTER_KEY = `base64:${randomBytes(32).toString("base64")}`;
  process.env.ENCRYPTION_KEY_VERSION = "1";
  __resetKeyringForTests();
  payerSecretEnc = encryptSecret(payer.secret());
  adminSecretEnc = encryptSecret(admin.secret());
});

function simSuccess(retval: xdr.ScVal = xdr.ScVal.scvVoid()) {
  return {
    _parsed: true,
    id: "1",
    latestLedger: 100,
    events: [],
    minResourceFee: "100",
    transactionData: new SorobanDataBuilder(),
    result: { auth: [], retval },
  };
}

function simContractError(code: number) {
  return {
    _parsed: true,
    id: "1",
    latestLedger: 100,
    events: [],
    error: `HostError: Error(Contract, #${code})`,
  };
}

// Minimal fake of the rpc.Server surface the contract client uses.
function fakeServer(overrides: Partial<Record<string, unknown>> = {}) {
  const base = {
    serverURL: new URL("https://rpc.test"),
    getAccount: vi.fn(async (publicKey: string) => new Account(publicKey, "1")),
    simulateTransaction: vi.fn().mockResolvedValue(simSuccess()),
    sendTransaction: vi.fn().mockResolvedValue({ status: "PENDING", hash: TX_HASH }),
    getTransaction: vi.fn().mockResolvedValue({ status: "SUCCESS" }),
    ...overrides,
  };
  return base;
}

function service(server: ReturnType<typeof fakeServer>) {
  return createEscrowService({
    server: server as unknown as rpc.Server,
    contractId: CONTRACT_ID,
    networkPassphrase: PASSPHRASE,
    adminEncryptedSecret: adminSecretEnc,
  });
}

/** The transaction handed to sendTransaction, its invoked function and args. */
function sentCall(server: ReturnType<typeof fakeServer>) {
  const tx = server.sendTransaction.mock.calls[0]![0] as Transaction;
  const op = tx.operations[0] as { func: xdr.HostFunction };
  const call = op.func.invokeContract();
  return {
    tx,
    contractId: Address.fromScAddress(call.contractAddress()).toString(),
    fn: call.functionName().toString(),
    args: call.args().map((a) => scValToNative(a)),
  };
}

function signedBy(tx: Transaction, keypair: Keypair): boolean {
  return tx.signatures.some((s) => keypair.verify(tx.hash(), s.signature()));
}

describe("escrowJobId", () => {
  it("is sha256 of the payment id, as 32 bytes", () => {
    const id = escrowJobId("payment-1");
    expect(id).toHaveLength(32);
    expect(id.equals(createHash("sha256").update("payment-1").digest())).toBe(true);
  });
});

describe("toStroops", () => {
  it("converts whole and fractional amounts", () => {
    expect(toStroops(new Decimal("10"))).toBe(100_000_000n);
    expect(toStroops(new Decimal("0.0000001"))).toBe(1n);
  });

  it("rejects zero, negative and sub-stroop amounts", () => {
    expect(() => toStroops(new Decimal(0))).toThrow();
    expect(() => toStroops(new Decimal(-1))).toThrow();
    expect(() => toStroops(new Decimal("0.00000001"))).toThrow();
  });
});

/** For the tests that do not look at the hash handed over before sending. */
const notNoted = async () => {};

describe("EscrowService.deposit", () => {
  it("hands over the hash of the transaction it is about to send, before sending it", async () => {
    const server = fakeServer();
    const noted: string[] = [];
    await service(server).deposit({
      jobId,
      encryptedSecret: payerSecretEnc,
      amount: new Decimal(1),
      beforeSend: async (hash) => {
        expect(server.sendTransaction).not.toHaveBeenCalled();
        noted.push(hash);
      },
    });
    expect(noted).toEqual([sentCall(server).tx.hash().toString("hex")]);
  });

  it("sends nothing when the hash could not be written down", async () => {
    const server = fakeServer();
    const deposit = service(server).deposit({
      jobId,
      encryptedSecret: payerSecretEnc,
      amount: new Decimal(1),
      beforeSend: () => Promise.reject(new Error("connection lost")),
    });
    await expect(deposit).rejects.toThrow("connection lost");
    expect(server.sendTransaction).not.toHaveBeenCalled();
  });

  it("invokes deposit from the payer and returns the tx hash", async () => {
    const server = fakeServer();
    const { txHash } = await service(server).deposit({
      jobId,
      encryptedSecret: payerSecretEnc,
      amount: new Decimal("12.5"),
      beforeSend: notNoted,
    });

    expect(txHash).toBe(TX_HASH);
    const { tx, fn, args } = sentCall(server);
    expect(fn).toBe("deposit");
    expect(Buffer.from(args[0] as Uint8Array).equals(jobId)).toBe(true);
    expect(args[1]).toBe(payer.publicKey());
    expect(args[2]).toBe(125_000_000n);
    expect(tx.source).toBe(payer.publicKey());
    expect(signedBy(tx, payer)).toBe(true);
  });

  it("polls getTransaction until the transaction lands", async () => {
    const server = fakeServer({
      getTransaction: vi
        .fn()
        .mockResolvedValueOnce({ status: "NOT_FOUND" })
        .mockResolvedValue({ status: "SUCCESS" }),
    });
    await service(server).deposit({
      jobId,
      encryptedSecret: payerSecretEnc,
      amount: new Decimal(1),
      beforeSend: notNoted,
    });
    expect(server.getTransaction).toHaveBeenCalledTimes(2);
    expect(server.getTransaction).toHaveBeenCalledWith(TX_HASH);
  });

  it("maps JobExists to a typed error and sends nothing", async () => {
    const server = fakeServer({
      simulateTransaction: vi.fn().mockResolvedValue(simContractError(3)),
    });
    const err = await service(server)
      .deposit({
        jobId,
        encryptedSecret: payerSecretEnc,
        amount: new Decimal(1),
        beforeSend: notNoted,
      })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(EscrowContractError);
    expect(err).toMatchObject({ method: "deposit", code: "JobExists" });
    expect(server.sendTransaction).not.toHaveBeenCalled();
  });
});

describe("a Stellar RPC too busy to answer", () => {
  // The SDK throws the RPC's JSON-RPC error as it came: a plain object, not an Error.
  const BUSY = { code: -32004, message: "preflight queue full; retry later" };
  const pay = (server: ReturnType<typeof fakeServer>) =>
    service(server).deposit({
      jobId,
      encryptedSecret: payerSecretEnc,
      amount: new Decimal(1),
      beforeSend: notNoted,
    });

  it("is asked again, and the payment goes on, sent once", async () => {
    const server = fakeServer({
      simulateTransaction: vi.fn().mockRejectedValueOnce(BUSY).mockResolvedValue(simSuccess()),
    });
    expect(await pay(server)).toEqual({ txHash: TX_HASH });
    expect(server.sendTransaction).toHaveBeenCalledTimes(1);
  });

  it("fails the call in the RPC's own words when it stays busy, with nothing sent", async () => {
    const server = fakeServer({ simulateTransaction: vi.fn().mockRejectedValue(BUSY) });
    await expect(pay(server)).rejects.toThrow("preflight queue full; retry later");
    expect(server.sendTransaction).not.toHaveBeenCalled();
  });

  it("is asked again for the self-refund window, which is read before each deposit", async () => {
    const window = simSuccess(nativeToScVal(17_280, { type: "u32" }));
    const server = fakeServer({
      simulateTransaction: vi.fn().mockRejectedValueOnce(BUSY).mockResolvedValue(window),
    });
    expect(await service(server).getTimeout()).toBe(17_280);
  });
});

describe("EscrowService.release / refund", () => {
  it.each(["release", "refund"] as const)("%s is sourced and signed by the admin", async (fn) => {
    const server = fakeServer();
    expect(await service(server)[fn](jobId)).toEqual({ txHash: TX_HASH });
    const sent = sentCall(server);
    expect(sent.fn).toBe(fn);
    expect(Buffer.from(sent.args[0] as Uint8Array).equals(jobId)).toBe(true);
    expect(sent.tx.source).toBe(admin.publicKey());
    expect(signedBy(sent.tx, admin)).toBe(true);
    expect(signedBy(sent.tx, payer)).toBe(false);
  });

  it("maps NotHeld (already settled) to a typed error", async () => {
    const server = fakeServer({
      simulateTransaction: vi.fn().mockResolvedValue(simContractError(5)),
    });
    await expect(service(server).release(jobId)).rejects.toMatchObject({
      name: "EscrowContractError",
      method: "release",
      code: "NotHeld",
    });
    expect(server.sendTransaction).not.toHaveBeenCalled();
  });

  it("throws EscrowTxFailedError when the transaction fails on-chain", async () => {
    const server = fakeServer({
      getTransaction: vi.fn().mockResolvedValue({ status: "FAILED" }),
    });
    const err = await service(server)
      .refund(jobId)
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(EscrowTxFailedError);
    expect(err).toMatchObject({ method: "refund", txHash: TX_HASH, status: "FAILED" });
  });

  it("surfaces simulation failures that are not contract errors", async () => {
    const server = fakeServer({
      simulateTransaction: vi.fn().mockResolvedValue({
        _parsed: true,
        id: "1",
        latestLedger: 100,
        events: [],
        error: "HostError: Error(Budget, ExceededLimit)",
      }),
    });
    await expect(service(server).release(jobId)).rejects.toThrow(/ExceededLimit/);
    expect(server.sendTransaction).not.toHaveBeenCalled();
  });

  it.each(["ERROR", "TRY_AGAIN_LATER"])(
    "says nothing moved when the network turns the send away with %s",
    async (status) => {
      const server = fakeServer({
        sendTransaction: vi.fn().mockResolvedValue({ status, hash: TX_HASH }),
      });
      const err = await service(server)
        .release(jobId)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(EscrowNotSentError);
      expect((err as Error).message).toContain(status);
      expect(escrowCallMovedNothing(err)).toBe(true);
      expect(server.getTransaction).not.toHaveBeenCalled();
    },
  );

  it("sends the treasury's transactions one after another, so none is turned away", async () => {
    // As the network does: one waiting transaction per account, then its sequence moves on.
    let sequence = 1;
    let waiting = false;
    const server = fakeServer({
      getAccount: vi.fn(async (publicKey: string) => new Account(publicKey, String(sequence))),
      sendTransaction: vi.fn(async () => {
        const status = waiting ? "TRY_AGAIN_LATER" : "PENDING";
        waiting = true;
        return { status, hash: TX_HASH };
      }),
      getTransaction: vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        waiting = false;
        sequence += 1;
        return { status: "SUCCESS" };
      }),
    });

    await Promise.all([
      service(server).release(jobId),
      service(server).refund(escrowJobId("payment-2")),
      service(server).release(escrowJobId("payment-3")),
    ]);

    const sequences = server.sendTransaction.mock.calls.map(([tx]) => (tx as Transaction).sequence);
    expect(sequences).toEqual(["2", "3", "4"]);
  });

  it("does not hold up the next treasury transaction for a call that never answers", async () => {
    vi.useFakeTimers();
    try {
      const stuck = fakeServer({ getAccount: vi.fn(() => new Promise<never>(() => {})) });
      const next = fakeServer();
      void service(stuck).release(jobId);
      const sent = service(next).release(escrowJobId("payment-2"));
      await vi.advanceTimersByTimeAsync(29_000);
      expect(next.sendTransaction).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(sent).resolves.toEqual({ txHash: TX_HASH });
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks whether a release is still wanted when its turn comes, and sends nothing on a no", async () => {
    let wanted = true;
    const first = fakeServer({
      getTransaction: vi.fn(async () => {
        wanted = false; // decided while the second release waits for its turn
        return { status: "SUCCESS" };
      }),
    });
    const second = fakeServer();
    const [, released] = await Promise.all([
      service(first).release(jobId),
      service(second).release(escrowJobId("payment-2"), async () => wanted),
    ]);
    expect(released).toBeNull();
    expect(second.sendTransaction).not.toHaveBeenCalled();
  });

  it("goes on with the next treasury transaction after one fails", async () => {
    const down = fakeServer({ getAccount: vi.fn().mockRejectedValue(new Error("rpc is down")) });
    const [failed, sent] = await Promise.allSettled([
      service(down).release(jobId),
      service(fakeServer()).release(escrowJobId("payment-2")),
    ]);
    expect(failed.status).toBe("rejected");
    expect(sent.status).toBe("fulfilled");
  });

  it.each([
    [
      "being told the network has it already",
      { sendTransaction: vi.fn().mockResolvedValue({ status: "DUPLICATE", hash: TX_HASH }) },
    ],
    ["sending it", { sendTransaction: vi.fn().mockRejectedValue(new Error("socket hang up")) }],
    ["waiting for it", { getTransaction: vi.fn().mockRejectedValue(new Error("socket hang up")) }],
  ])("gives the hash of a transaction it lost sight of while %s", async (_when, overrides) => {
    const server = fakeServer(overrides);
    const err = await service(server)
      .deposit({
        jobId,
        encryptedSecret: payerSecretEnc,
        amount: new Decimal(1),
        beforeSend: notNoted,
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EscrowTxFailedError);
    expect(err).toMatchObject({
      status: "UNKNOWN",
      txHash: sentCall(server).tx.hash().toString("hex"),
    });
  });
});

describe("EscrowService.refundAfterTimeout", () => {
  it("is sourced and signed by the payer, never the admin", async () => {
    const server = fakeServer();
    const { txHash } = await service(server).refundAfterTimeout({
      jobId,
      encryptedSecret: payerSecretEnc,
    });

    expect(txHash).toBe(TX_HASH);
    const sent = sentCall(server);
    expect(sent.fn).toBe("refund_after_timeout");
    expect(Buffer.from(sent.args[0] as Uint8Array).equals(jobId)).toBe(true);
    expect(sent.tx.source).toBe(payer.publicKey());
    expect(signedBy(sent.tx, payer)).toBe(true);
    expect(signedBy(sent.tx, admin)).toBe(false);
  });

  it("maps DeadlineNotReached to a typed error and sends nothing", async () => {
    const server = fakeServer({
      simulateTransaction: vi.fn().mockResolvedValue(simContractError(7)),
    });
    await expect(
      service(server).refundAfterTimeout({ jobId, encryptedSecret: payerSecretEnc }),
    ).rejects.toMatchObject({
      name: "EscrowContractError",
      method: "refund_after_timeout",
      code: "DeadlineNotReached",
    });
    expect(server.sendTransaction).not.toHaveBeenCalled();
  });
});

describe("EscrowService timeout", () => {
  it("reads the self-refund window without sending anything", async () => {
    const server = fakeServer({
      simulateTransaction: vi
        .fn()
        .mockResolvedValue(simSuccess(nativeToScVal(17_280, { type: "u32" }))),
    });

    expect(await service(server).getTimeout()).toBe(17_280);
    expect(server.sendTransaction).not.toHaveBeenCalled();
  });

  it("sets the window as the admin", async () => {
    const server = fakeServer();
    const { txHash } = await service(server).setTimeout(12);

    expect(txHash).toBe(TX_HASH);
    const sent = sentCall(server);
    expect(sent.fn).toBe("set_timeout");
    expect(sent.args[0]).toBe(12);
    expect(sent.tx.source).toBe(admin.publicKey());
    expect(signedBy(sent.tx, admin)).toBe(true);
  });

  it("reads the network's latest ledger", async () => {
    const server = fakeServer({
      getLatestLedger: vi
        .fn()
        .mockResolvedValue({ id: "x", protocolVersion: 23, sequence: 4_985_221 }),
    });

    expect(await service(server).getLatestLedger()).toBe(4_985_221);
  });
});

describe("EscrowService.getLastClosedLedger", () => {
  it("reads the RPC's close time, which is in seconds", async () => {
    const server = fakeServer({
      getLatestLedger: vi.fn().mockResolvedValue({ sequence: 1, closeTime: "1797919937" }),
    });
    expect(await service(server).getLastClosedLedger()).toEqual({
      sequence: 1,
      closedAt: new Date("2026-12-22T06:12:17.000Z"),
    });
  });
});

describe("EscrowService.getJob", () => {
  it("takes a missing job for an answer only from a ledger that is new enough", async () => {
    // simContractError answers from ledger 100.
    const server = fakeServer({
      simulateTransaction: vi.fn().mockResolvedValue(simContractError(4)),
    });
    expect(await service(server).getJob(jobId)).toBeNull();
    expect(await service(server).getJob(jobId, { asOf: 100 })).toBeNull();
    await expect(service(server).getJob(jobId, { asOf: 101 })).rejects.toThrow(/ledger 100/);
  });

  it("decodes a stored job", async () => {
    const job = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("amount"),
        val: nativeToScVal(125_000_000n, { type: "i128" }),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("deadline_ledger"),
        val: nativeToScVal(4_941_229, { type: "u32" }),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("from"),
        val: new Address(payer.publicKey()).toScVal(),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("status"),
        val: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Held")]),
      }),
    ]);
    const server = fakeServer({ simulateTransaction: vi.fn().mockResolvedValue(simSuccess(job)) });

    const result = await service(server).getJob(jobId);

    expect(result).not.toBeNull();
    expect(result!.from).toBe(payer.publicKey());
    expect(result!.amount.equals(new Decimal("12.5"))).toBe(true);
    expect(result!.deadlineLedger).toBe(4_941_229);
    expect(result!.status).toBe("Held");
    expect(server.sendTransaction).not.toHaveBeenCalled();
  });

  it("returns null for a job that was never deposited", async () => {
    const server = fakeServer({
      simulateTransaction: vi.fn().mockResolvedValue(simContractError(4)),
    });
    await expect(service(server).getJob(jobId)).resolves.toBeNull();
  });
});

describe("EscrowService.getFeeCharged", () => {
  it("returns the fee the transaction charged, in XLM", async () => {
    const resultXdr = { feeCharged: () => xdr.Int64.fromString("1060597") };
    const server = fakeServer({
      getTransaction: vi.fn().mockResolvedValue({ status: "SUCCESS", resultXdr }),
    });

    const fee = await service(server).getFeeCharged(TX_HASH);

    expect(fee!.toFixed(7)).toBe("0.1060597");
    expect(server.getTransaction).toHaveBeenCalledWith(TX_HASH);
  });

  it("returns null when the RPC no longer has the transaction", async () => {
    const server = fakeServer({
      getTransaction: vi.fn().mockResolvedValue({ status: "NOT_FOUND" }),
    });

    expect(await service(server).getFeeCharged(TX_HASH)).toBeNull();
  });
});

describe("EscrowService.getToken", () => {
  it("reads the token the instance holds, without sending anything", async () => {
    const server = fakeServer({
      simulateTransaction: vi
        .fn()
        .mockResolvedValue(simSuccess(Address.fromString(USDC_TOKEN).toScVal())),
    });

    await expect(service(server).getToken()).resolves.toBe(USDC_TOKEN);
    expect(server.sendTransaction).not.toHaveBeenCalled();
  });
});

describe("escrowHoldsAsset", () => {
  beforeEach(() => {
    process.env.ESCROW_CONTRACT_ID_USDC = USDC_CONTRACT_ID;
    __resetEscrowTokensForTests();
  });
  afterEach(() => {
    delete process.env.ESCROW_CONTRACT_ID_USDC;
  });

  const holding = (token: string) => ({ getToken: vi.fn().mockResolvedValue(token) });

  it("is true when the instance holds the asset's own token contract", async () => {
    await expect(escrowHoldsAsset("USDC", holding(USDC_TOKEN))).resolves.toBe(true);
    await expect(escrowHoldsAsset("XLM", holding(XLM_TOKEN))).resolves.toBe(true);
  });

  it("is false when the instance set for USDC holds XLM", async () => {
    await expect(escrowHoldsAsset("USDC", holding(XLM_TOKEN))).resolves.toBe(false);
  });

  it("is false for an instance that was never initialized", async () => {
    const escrow = {
      getToken: vi.fn().mockRejectedValue(new EscrowContractError("token", "NotInitialized")),
    };
    await expect(escrowHoldsAsset("USDC", escrow)).resolves.toBe(false);
  });

  it("does not guess when the contract cannot be read", async () => {
    const escrow = { getToken: vi.fn().mockRejectedValue(new Error("rpc down")) };
    await expect(escrowHoldsAsset("USDC", escrow)).rejects.toThrow("rpc down");
  });

  it("asks once for a match, and again after a mismatch", async () => {
    const wrong = holding(XLM_TOKEN);
    await escrowHoldsAsset("USDC", wrong);
    await escrowHoldsAsset("USDC", wrong);
    expect(wrong.getToken).toHaveBeenCalledTimes(2);

    const right = holding(USDC_TOKEN);
    await escrowHoldsAsset("USDC", right);
    await expect(escrowHoldsAsset("USDC", right)).resolves.toBe(true);
    expect(right.getToken).toHaveBeenCalledTimes(1);
  });

  it("asks again when the asset's contract ID changes", async () => {
    const escrow = holding(USDC_TOKEN);
    await escrowHoldsAsset("USDC", escrow);
    process.env.ESCROW_CONTRACT_ID_USDC = CONTRACT_ID;
    await escrowHoldsAsset("USDC", escrow);
    expect(escrow.getToken).toHaveBeenCalledTimes(2);
  });
});

describe("escrowFor", () => {
  afterEach(() => {
    delete process.env.ESCROW_CONTRACT_ID_USDC;
    delete process.env.SOROBAN_RPC_URL;
    __resetSorobanRpcForTests();
  });

  it("sends to the contract ID read when the call is made", async () => {
    const server = fakeServer();
    let contractId = CONTRACT_ID;
    const escrow = createEscrowService({
      server: server as unknown as rpc.Server,
      contractId: () => contractId,
      networkPassphrase: PASSPHRASE,
      adminEncryptedSecret: adminSecretEnc,
    });
    contractId = USDC_CONTRACT_ID;
    await escrow.release(jobId);
    expect(sentCall(server).contractId).toBe(USDC_CONTRACT_ID);
  });

  it("fails the call, not the lookup, when the asset's contract ID is not set", async () => {
    process.env.SOROBAN_RPC_URL = "https://rpc.test";
    const escrow = escrowFor("USDC");
    await expect(escrow.getTimeout()).rejects.toThrow("ESCROW_CONTRACT_ID_USDC is not set");
  });

  it("refuses an asset that has no escrow", () => {
    expect(() => escrowFor("USDT")).toThrow("No escrow holds USDT");
  });
});
