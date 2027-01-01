import { randomBytes } from "node:crypto";
import type { Horizon } from "@stellar/stellar-sdk";
import { Account, Keypair, StrKey } from "@stellar/stellar-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "@/lib/money";
import { __resetKeyringForTests, decryptSecret } from "@/server/crypto/envelope";
import { createWalletService, TxOutcomeUnknownError } from "@/server/stellar/wallet";

const PASSPHRASE = "Test SDF Network ; September 2015";

beforeEach(() => {
  process.env.ENCRYPTION_MASTER_KEY = `base64:${randomBytes(32).toString("base64")}`;
  process.env.ENCRYPTION_KEY_VERSION = "1";
  __resetKeyringForTests();
});

// Minimal chainable fake of the Horizon.Server surface the wallet uses.
function fakeServer(overrides: Partial<Record<string, unknown>> = {}) {
  const base = {
    loadAccount: vi.fn(),
    fetchBaseFee: vi.fn().mockResolvedValue(100),
    submitTransaction: vi.fn(),
    transactions: vi.fn(),
    payments: vi.fn(),
    ...overrides,
  };
  return base as unknown as Horizon.Server;
}

describe("WalletService.generate", () => {
  it("produces a valid G-public key and a decryptable S-secret", () => {
    const svc = createWalletService(fakeServer(), PASSPHRASE);
    const { publicKey, encryptedSecret, secretKeyVersion } = svc.generate();
    expect(StrKey.isValidEd25519PublicKey(publicKey)).toBe(true);
    expect(publicKey.startsWith("G")).toBe(true);
    expect(secretKeyVersion).toBe(1);
    const secret = decryptSecret(encryptedSecret);
    expect(StrKey.isValidEd25519SecretSeed(secret)).toBe(true);
    expect(secret.startsWith("S")).toBe(true);
  });
});

describe("WalletService.getBalance", () => {
  it("parses the native balance from a Horizon account", async () => {
    const server = fakeServer({
      loadAccount: vi.fn().mockResolvedValue({
        balances: [
          { asset_type: "credit_alphanum4", balance: "5.0" },
          { asset_type: "native", balance: "123.4567890" },
        ],
      }),
    });
    const svc = createWalletService(server, PASSPHRASE);
    const bal = await svc.getBalance("GABC");
    expect(bal.equals(new Decimal("123.4567890"))).toBe(true);
  });

  it("returns 0 when the account is not yet funded (404)", async () => {
    const server = fakeServer({
      loadAccount: vi.fn().mockRejectedValue({ name: "NotFoundError", response: { status: 404 } }),
    });
    const svc = createWalletService(server, PASSPHRASE);
    expect((await svc.getBalance("GABC")).isZero()).toBe(true);
  });
});

describe("WalletService.sendXlm", () => {
  it("builds a native payment with memo and submits it", async () => {
    const sourceSvc = createWalletService(fakeServer(), PASSPHRASE);
    const { publicKey, encryptedSecret } = sourceSvc.generate();
    const submit = vi.fn().mockResolvedValue({ hash: "deadbeef" });
    const server = fakeServer({
      loadAccount: vi.fn().mockResolvedValue({
        accountId: () => publicKey,
        sequenceNumber: () => "1",
        incrementSequenceNumber: () => undefined,
      }),
      fetchBaseFee: vi.fn().mockResolvedValue(100),
      submitTransaction: submit,
    });
    const svc = createWalletService(server, PASSPHRASE);
    const res = await svc.sendXlm({
      encryptedSecret,
      destination: "GDQP2KPQGKIHYJGXNUIYOMHARUARCA7DJT5FO2FFOOKY3B2WSQHG4W37",
      amountXlm: new Decimal("12.5"),
      memo: "TXN-ABC123",
    });
    expect(res.txHash).toBe("deadbeef");
    expect(submit).toHaveBeenCalledTimes(1);
    const tx = submit.mock.calls[0]![0]! as {
      memo: { value: { toString: () => string } };
      operations: { type: string; amount: string; asset: { isNative: () => boolean } }[];
      timeBounds: { maxTime: string };
    };
    expect(tx.memo.value.toString()).toBe("TXN-ABC123");
    expect(tx.operations[0]!.type).toBe("payment");
    expect(tx.operations[0]!.amount).toBe("12.5000000"); // 7dp formatXlm
    expect(tx.operations[0]!.asset.isNative()).toBe(true);
    expect(tx.timeBounds.maxTime).not.toBe("0"); // setTimeout applied
  });
});

describe("WalletService.fundXlm", () => {
  const DEST = "GDQP2KPQGKIHYJGXNUIYOMHARUARCA7DJT5FO2FFOOKY3B2WSQHG4W37";

  async function fundWith(destinationExists: boolean) {
    const seed = createWalletService(fakeServer(), PASSPHRASE);
    const { publicKey, encryptedSecret } = seed.generate();
    const submit = vi.fn().mockResolvedValue({ hash: "fundhash" });
    const loadAccount = vi.fn(async (id: string) => {
      if (id === DEST && !destinationExists) {
        throw { name: "NotFoundError", response: { status: 404 } };
      }
      return {
        accountId: () => publicKey,
        sequenceNumber: () => "1",
        incrementSequenceNumber: () => undefined,
      };
    });
    const svc = createWalletService(
      fakeServer({ loadAccount, submitTransaction: submit }),
      PASSPHRASE,
    );
    const res = await svc.fundXlm({
      encryptedSecret,
      destination: DEST,
      amountXlm: new Decimal("20"),
      memo: "HeyPay test XLM",
    });
    const tx = submit.mock.calls[0]![0]! as {
      memo: { value: { toString: () => string } };
      operations: { type: string; amount?: string; startingBalance?: string }[];
    };
    return { res, tx };
  }

  it("creates the destination account when it does not exist yet", async () => {
    const { res, tx } = await fundWith(false);
    expect(res).toEqual({ txHash: "fundhash", created: true });
    expect(tx.operations[0]!.type).toBe("createAccount");
    expect(tx.operations[0]!.startingBalance).toBe("20.0000000");
    expect(tx.memo.value.toString()).toBe("HeyPay test XLM");
  });

  it("sends a plain payment to an existing account", async () => {
    const { res, tx } = await fundWith(true);
    expect(res).toEqual({ txHash: "fundhash", created: false });
    expect(tx.operations[0]!.type).toBe("payment");
    expect(tx.operations[0]!.amount).toBe("20.0000000");
  });
});

describe("WalletService submit-error translation", () => {
  /** A Horizon 400 as the SDK's axios surfaces it: a useless message, real codes. */
  const horizon400 = (operations: string[]) =>
    Object.assign(new Error("Request failed with status code 400"), {
      response: { data: { extras: { result_codes: { transaction: "tx_failed", operations } } } },
    });

  async function sendWith(error: unknown) {
    const seed = createWalletService(fakeServer(), PASSPHRASE);
    const { publicKey, encryptedSecret } = seed.generate();
    const server = fakeServer({
      loadAccount: vi.fn().mockResolvedValue({
        accountId: () => publicKey,
        sequenceNumber: () => "1",
        incrementSequenceNumber: () => undefined,
      }),
      fetchBaseFee: vi.fn().mockResolvedValue(100),
      submitTransaction: vi.fn().mockRejectedValue(error),
    });
    return createWalletService(server, PASSPHRASE).sendXlm({
      encryptedSecret,
      destination: "GDQP2KPQGKIHYJGXNUIYOMHARUARCA7DJT5FO2FFOOKY3B2WSQHG4W37",
      amountXlm: new Decimal("1"),
      memo: "TXN-1",
    });
  }

  it("explains op_no_trust rather than 'Request failed with status code 400'", async () => {
    await expect(sendWith(horizon400(["op_no_trust"]))).rejects.toThrow(
      /destination account does not accept this asset.*op_no_trust/,
    );
  });

  it("explains op_underfunded", async () => {
    await expect(sendWith(horizon400(["op_underfunded"]))).rejects.toThrow(
      /does not hold enough of this asset/,
    );
  });

  it("names an unmapped operation code rather than swallowing it", async () => {
    await expect(sendWith(horizon400(["op_malformed"]))).rejects.toThrow(/op_malformed/);
  });

  it("rethrows an error carrying no Horizon result codes", async () => {
    await expect(sendWith(new Error("socket hang up"))).rejects.toThrow("socket hang up");
  });
});

describe("WalletService.confirmTx", () => {
  it("returns true for a successful tx", async () => {
    const call = vi.fn().mockResolvedValue({ successful: true });
    const server = fakeServer({
      transactions: vi.fn().mockReturnValue({ transaction: () => ({ call }) }),
    });
    const svc = createWalletService(server, PASSPHRASE);
    expect(await svc.confirmTx("abc")).toBe(true);
  });

  it("returns false for a failed tx", async () => {
    const call = vi.fn().mockResolvedValue({ successful: false });
    const server = fakeServer({
      transactions: vi.fn().mockReturnValue({ transaction: () => ({ call }) }),
    });
    const svc = createWalletService(server, PASSPHRASE);
    expect(await svc.confirmTx("abc")).toBe(false);
  });
});

describe("WalletService.listIncomingPayments", () => {
  it("maps native incoming payments and returns the new cursor", async () => {
    const records = [
      {
        id: "1",
        type: "payment",
        asset_type: "native",
        to: "GME",
        from: "GX",
        amount: "10.0",
        transaction_hash: "h1",
        created_at: "2026-06-28T00:00:00Z",
        paging_token: "c1",
      },
      {
        id: "2",
        type: "payment",
        asset_type: "native",
        to: "GOTHER",
        from: "GX",
        amount: "5.0",
        transaction_hash: "h2",
        created_at: "2026-06-28T00:01:00Z",
        paging_token: "c2",
      },
      {
        // create_account carries account/funder/starting_balance, never to/from/amount.
        id: "3",
        type: "create_account",
        account: "GME",
        funder: "GX",
        starting_balance: "1.0",
        transaction_hash: "h3",
        created_at: "2026-06-28T00:02:00Z",
        paging_token: "c3",
      },
    ];
    const call = vi.fn().mockResolvedValue({ records });
    const builder = { order: vi.fn(), limit: vi.fn(), cursor: vi.fn(), call };
    builder.order.mockReturnValue(builder);
    builder.limit.mockReturnValue(builder);
    builder.cursor.mockReturnValue(builder);
    const server = fakeServer({
      payments: vi.fn().mockReturnValue({ forAccount: vi.fn().mockReturnValue(builder) }),
    });
    const svc = createWalletService(server, PASSPHRASE);
    const out = await svc.listIncomingPayments("GME", "c0");
    // payment TO GME, and the create_account that first funded GME; GOTHER's excluded.
    expect(out.items).toHaveLength(2);
    expect(out.items[0]!.txHash).toBe("h1");
    expect(out.items[0]!.amount.equals(new Decimal("10.0"))).toBe(true);
    expect(out.items[0]!.asset).toBe("XLM");
    expect(out.items[1]!.txHash).toBe("h3");
    expect(out.items[1]!.amount.equals(new Decimal("1.0"))).toBe(true);
    expect(out.items[1]!.from).toBe("GX");
    expect(out.cursor).toBe("c3"); // advances past every scanned record
    expect(builder.cursor).toHaveBeenCalledWith("c0");
  });

  it("reports a path payment by what arrived, and never the wallet's own swap", async () => {
    const path = (id: string, type: string, from: string) => ({
      id,
      type,
      from,
      to: "GME",
      asset_type: "native",
      amount: "3.0",
      source_asset_type: "credit_alphanum4",
      source_amount: "1.0",
      transaction_hash: `h${id}`,
      created_at: "2026-12-22T00:00:00Z",
      paging_token: `c${id}`,
    });
    const records = [
      path("1", "path_payment_strict_send", "GX"),
      path("2", "path_payment_strict_receive", "GX"),
      path("3", "path_payment_strict_send", "GME"),
    ];
    const builder = {
      order: vi.fn(),
      limit: vi.fn(),
      cursor: vi.fn(),
      call: vi.fn().mockResolvedValue({ records }),
    };
    builder.order.mockReturnValue(builder);
    builder.limit.mockReturnValue(builder);
    const server = fakeServer({
      payments: vi.fn().mockReturnValue({ forAccount: vi.fn().mockReturnValue(builder) }),
    });
    const { items } = await createWalletService(server, PASSPHRASE).listIncomingPayments("GME");
    expect(items.map((i) => [i.id, i.asset, i.amount.toString()])).toEqual([
      ["1", "XLM", "3"],
      ["2", "XLM", "3"],
    ]);
  });

  it("does not report a sponsored account's empty creation as a deposit", async () => {
    const records = [
      {
        id: "1",
        type: "create_account",
        account: "GME",
        funder: "GSPONSOR",
        starting_balance: "0.0000000",
        transaction_hash: "h1",
        created_at: "2026-10-07T00:00:00Z",
        paging_token: "c1",
      },
    ];
    const builder = {
      order: vi.fn(),
      limit: vi.fn(),
      cursor: vi.fn(),
      call: vi.fn().mockResolvedValue({ records }),
    };
    builder.order.mockReturnValue(builder);
    builder.limit.mockReturnValue(builder);
    const server = fakeServer({
      payments: vi.fn().mockReturnValue({ forAccount: vi.fn().mockReturnValue(builder) }),
    });
    const out = await createWalletService(server, PASSPHRASE).listIncomingPayments("GME");
    expect(out.items).toEqual([]);
    expect(out.cursor).toBe("c1"); // still scanned, so it is not read again
  });
});

describe("WalletService.activateSponsored", () => {
  // Circle's testnet issuer, the default for USDC off mainnet.
  const ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
  const usdcLine = {
    asset_type: "credit_alphanum4",
    asset_code: "USDC",
    asset_issuer: ISSUER,
    balance: "0.0000000",
  };
  type SubmittedTx = {
    source: string;
    fee: string;
    signatures: unknown[];
    operations: {
      type: string;
      source?: string;
      sponsoredId?: string;
      destination?: string;
      startingBalance?: string;
      line?: { code: string; issuer: string };
    }[];
  };

  /** `walletBalances` is what Horizon holds for the wallet; null when it has no account. */
  async function activate(walletBalances: unknown[] | null) {
    const keys = createWalletService(fakeServer(), PASSPHRASE);
    const sponsor = keys.generate();
    const wallet = keys.generate();
    const submit = vi.fn().mockResolvedValue({ hash: "sponsorhash" });
    const loadAccount = vi.fn(async (id: string) => {
      if (id === wallet.publicKey) {
        if (!walletBalances) throw { name: "NotFoundError", response: { status: 404 } };
        return { balances: walletBalances };
      }
      return {
        accountId: () => sponsor.publicKey,
        sequenceNumber: () => "1",
        incrementSequenceNumber: () => undefined,
      };
    });
    const svc = createWalletService(
      fakeServer({ loadAccount, submitTransaction: submit }),
      PASSPHRASE,
    );
    const res = await svc.activateSponsored({
      sponsorEncryptedSecret: sponsor.encryptedSecret,
      encryptedSecret: wallet.encryptedSecret,
      assets: ["USDC"],
    });
    const tx = submit.mock.calls[0]?.[0] as SubmittedTx | undefined;
    return { res, tx, sponsor: sponsor.publicKey, wallet: wallet.publicKey };
  }

  it("creates the account empty and adds the trustline, all under the sponsor", async () => {
    const { res, tx, sponsor, wallet } = await activate(null);
    expect(res).toEqual({ txHash: "sponsorhash", created: true, trustlines: ["USDC"] });
    // The sponsor is the source, so the fee is the sponsor's too.
    expect(tx!.source).toBe(sponsor);
    expect(tx!.operations.map((op) => op.type)).toEqual([
      "beginSponsoringFutureReserves",
      "createAccount",
      "changeTrust",
      "endSponsoringFutureReserves",
    ]);
    const [begin, create, trust, end] = tx!.operations;
    expect(begin!.sponsoredId).toBe(wallet);
    expect(create!.destination).toBe(wallet);
    // No XLM reaches the wallet: there is nothing for its owner to see or spend.
    expect(Number(create!.startingBalance)).toBe(0);
    expect(trust!.source).toBe(wallet);
    expect(trust!.line).toMatchObject({ code: "USDC", issuer: ISSUER });
    expect(end!.source).toBe(wallet);
    expect(tx!.signatures).toHaveLength(2); // the sponsor and the wallet
  });

  it("sponsors only the trustline when the account already exists", async () => {
    const { res, tx } = await activate([{ asset_type: "native", balance: "5.0000000" }]);
    expect(res).toEqual({ txHash: "sponsorhash", created: false, trustlines: ["USDC"] });
    expect(tx!.operations.map((op) => op.type)).toEqual([
      "beginSponsoringFutureReserves",
      "changeTrust",
      "endSponsoringFutureReserves",
    ]);
  });

  it("sends nothing when the account already holds the trustline", async () => {
    const { res, tx } = await activate([{ asset_type: "native", balance: "5.0000000" }, usdcLine]);
    expect(res).toEqual({ txHash: null, created: false, trustlines: [] });
    expect(tx).toBeUndefined();
  });
});

describe("WalletService.holdsOtherIssuer", () => {
  // Circle's testnet issuer is the default; any other issuer's USDC is a different asset.
  const OURS = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
  const OTHER = "GCKFBEIYV2U22IO2BJ4KVJOIP7XPWQGQFKKWXR6DOSJBV7STMAQSMTGG";
  const native = { asset_type: "native", balance: "20.0000000" };
  const usdc = (issuer: string, balance: string) => ({
    asset_type: "credit_alphanum4",
    asset_code: "USDC",
    asset_issuer: issuer,
    balance,
  });
  const holding = (...balances: unknown[]) =>
    createWalletService(
      fakeServer({ loadAccount: vi.fn().mockResolvedValue({ balances }) }),
      PASSPHRASE,
    );

  it("is true when the account holds USDC from an issuer that is not ours", async () => {
    const svc = holding(native, usdc(OTHER, "20.0000000"));
    expect(await svc.holdsOtherIssuer("GABC", "USDC")).toBe(true);
  });

  it("is true even when the account also holds ours", async () => {
    const svc = holding(native, usdc(OURS, "0.5000000"), usdc(OTHER, "20.0000000"));
    expect(await svc.holdsOtherIssuer("GABC", "USDC")).toBe(true);
  });

  it("is false when the only USDC is ours", async () => {
    const svc = holding(native, usdc(OURS, "50.0000000"));
    expect(await svc.holdsOtherIssuer("GABC", "USDC")).toBe(false);
  });

  it("is false for an empty trustline to another issuer: nothing is held", async () => {
    const svc = holding(native, usdc(OTHER, "0.0000000"));
    expect(await svc.holdsOtherIssuer("GABC", "USDC")).toBe(false);
  });

  it("is false for XLM, which has no issuer, without asking Horizon", async () => {
    const loadAccount = vi.fn();
    const svc = createWalletService(fakeServer({ loadAccount }), PASSPHRASE);
    expect(await svc.holdsOtherIssuer("GABC", "XLM")).toBe(false);
    expect(loadAccount).not.toHaveBeenCalled();
  });

  it("is false for an account that does not exist yet", async () => {
    const svc = createWalletService(
      fakeServer({
        loadAccount: vi
          .fn()
          .mockRejectedValue({ name: "NotFoundError", response: { status: 404 } }),
      }),
      PASSPHRASE,
    );
    expect(await svc.holdsOtherIssuer("GABC", "USDC")).toBe(false);
  });
});

describe("WalletService.swap", () => {
  const notFound = { name: "NotFoundError", response: { status: 404 } };

  /** Swaps 10 XLM against a Horizon that answers for the transaction as given. */
  async function trySwap(opts: { submitError?: unknown; tx?: unknown; op?: unknown }) {
    const { publicKey, encryptedSecret } = createWalletService(fakeServer(), PASSPHRASE).generate();
    const order: string[] = [];
    const svc = createWalletService(
      fakeServer({
        loadAccount: vi.fn(async () => new Account(publicKey, "1")),
        submitTransaction: vi.fn(async () => {
          order.push("sent");
          if (opts.submitError) throw opts.submitError;
        }),
        transactions: () => ({
          transaction: () => ({
            call: async () => {
              if (!opts.tx) throw notFound;
              return opts.tx;
            },
          }),
        }),
        operations: () => ({
          forTransaction: () => ({ call: async () => ({ records: opts.op ? [opts.op] : [] }) }),
        }),
      }),
      PASSPHRASE,
    );
    vi.useFakeTimers();
    try {
      const done = svc
        .swap({
          encryptedSecret,
          sendAsset: "XLM",
          destAsset: "USDC",
          path: [],
          feeXlm: new Decimal("0.0001"),
          beforeSend: async () => void order.push("written down"),
          mode: "strict_send",
          sendAmount: new Decimal("10"),
          destMin: new Decimal("9"),
        })
        .then(
          (result) => ({ result, error: null, order }),
          (error: unknown) => ({ result: null, error, order }),
        );
      await vi.advanceTimersByTimeAsync(60_000); // the wait for Horizon to see it
      return await done;
    } finally {
      vi.useRealTimers();
    }
  }
  const landed = { successful: true, fee_charged: "100" };

  it("hands over its hash before it sends, and reports what the chain says moved", async () => {
    const { result, order } = await trySwap({
      tx: landed,
      op: { source_amount: "10.0000000", amount: "9.4458598" },
    });
    expect(order).toEqual(["written down", "sent"]);
    expect(result!.received.toFixed(7)).toBe("9.4458598");
  });

  it("does not guess what a landed swap moved", async () => {
    expect((await trySwap({ tx: landed })).error).toBeInstanceOf(TxOutcomeUnknownError);
  });

  it("does not call a swap Horizon has not seen failed", async () => {
    const { error } = await trySwap({ submitError: new Error("timeout") });
    expect(error).toBeInstanceOf(TxOutcomeUnknownError);
  });
});

describe("WalletService.swapOutcome", () => {
  const HASH = "b".repeat(64);
  const SENT_BY = new Date("2026-10-09T00:00:00Z");
  // A swap can be taken for 30 seconds, and 60 more are allowed for clocks.
  const BEFORE_LAST_CHANCE = "2026-10-09T00:01:29Z";
  const AFTER_LAST_CHANCE = "2026-10-09T00:01:31Z";
  const notFound = { name: "NotFoundError", response: { status: 404 } };

  /** Horizon with its latest ledger closed at `latestClose`, answering for the swap as given. */
  function horizon(opts: { latestClose: string; tx?: unknown; txError?: unknown; op?: unknown }) {
    const ledgers = {
      order: () => ledgers,
      limit: () => ledgers,
      call: vi.fn().mockResolvedValue({ records: [{ closed_at: opts.latestClose }] }),
    };
    const txCall = opts.tx
      ? vi.fn().mockResolvedValue(opts.tx)
      : vi.fn().mockRejectedValue(opts.txError ?? notFound);
    const opCall = vi.fn().mockResolvedValue({ records: opts.op ? [opts.op] : [] });
    return createWalletService(
      fakeServer({
        ledgers: vi.fn().mockReturnValue(ledgers),
        transactions: vi.fn().mockReturnValue({ transaction: () => ({ call: txCall }) }),
        operations: vi.fn().mockReturnValue({ forTransaction: () => ({ call: opCall }) }),
      }),
      PASSPHRASE,
    );
  }

  it("reports what a swap in a ledger moved and was charged", async () => {
    const svc = horizon({
      latestClose: AFTER_LAST_CHANCE,
      tx: { successful: true, fee_charged: "100" },
      op: { source_amount: "10.0000000", amount: "9.4458598" },
    });
    const lookup = await svc.swapOutcome(HASH, SENT_BY);
    expect(lookup).toMatchObject({ state: "landed", result: { txHash: HASH, ok: true } });
    if (lookup.state !== "landed") throw new Error("expected a landed swap");
    expect(lookup.result.sent.toFixed(7)).toBe("10.0000000");
    expect(lookup.result.received.toFixed(7)).toBe("9.4458598");
    expect(lookup.result.feeXlm.toFixed(7)).toBe("0.0000100");
  });

  it("reports a swap a ledger took and failed, with only its fee", async () => {
    const svc = horizon({
      latestClose: AFTER_LAST_CHANCE,
      tx: { successful: false, fee_charged: "100" },
    });
    const lookup = await svc.swapOutcome(HASH, SENT_BY);
    expect(lookup).toMatchObject({ state: "landed", result: { ok: false, failure: null } });
    if (lookup.state !== "landed") throw new Error("expected a landed swap");
    expect(lookup.result.sent.isZero()).toBe(true);
    expect(lookup.result.feeXlm.toFixed(7)).toBe("0.0000100");
  });

  it("is expired when no ledger has it and one closed after its last chance", async () => {
    const svc = horizon({ latestClose: AFTER_LAST_CHANCE });
    expect(await svc.swapOutcome(HASH, SENT_BY)).toEqual({ state: "expired" });
  });

  it("is pending while Horizon has no ledger from after its last chance", async () => {
    const svc = horizon({ latestClose: BEFORE_LAST_CHANCE });
    expect(await svc.swapOutcome(HASH, SENT_BY)).toEqual({ state: "pending" });
  });

  it("throws when a swap went through and what it moved cannot be read", async () => {
    const svc = horizon({
      latestClose: AFTER_LAST_CHANCE,
      tx: { successful: true, fee_charged: "100" },
    });
    await expect(svc.swapOutcome(HASH, SENT_BY)).rejects.toThrow(/cannot be read/);
  });

  it("throws when Horizon cannot answer for the transaction", async () => {
    const svc = horizon({ latestClose: AFTER_LAST_CHANCE, txError: new Error("timeout") });
    await expect(svc.swapOutcome(HASH, SENT_BY)).rejects.toThrow("timeout");
  });
});

describe("WalletService.transfer", () => {
  const notFound = { name: "NotFoundError", response: { status: 404 } };
  const DEST = Keypair.random().publicKey();
  type Sent = {
    fee: string;
    memo: { type: string; value: unknown };
    timeBounds: { maxTime: string };
    operations: Record<string, unknown>[];
    hash(): Buffer;
  };

  /** Sends against a Horizon that answers the submission, and for the hash afterwards, as given. */
  async function send(
    over: Partial<Parameters<ReturnType<typeof createWalletService>["transfer"]>[0]> = {},
    horizon: { submitError?: unknown; tx?: unknown; txError?: unknown } = {
      tx: { successful: true, fee_charged: "100" },
    },
  ) {
    const { publicKey, encryptedSecret } = createWalletService(fakeServer(), PASSPHRASE).generate();
    const order: string[] = [];
    const submit = vi.fn(async (_tx: Sent, _opts?: unknown) => {
      order.push("sent");
      if (horizon.submitError) throw horizon.submitError;
    });
    const svc = createWalletService(
      fakeServer({
        loadAccount: vi.fn(async () => new Account(publicKey, "1")),
        submitTransaction: submit,
        transactions: () => ({
          transaction: () => ({
            call: async () => {
              if (!horizon.tx) throw horizon.txError ?? notFound;
              return horizon.tx;
            },
          }),
        }),
      }),
      PASSPHRASE,
    );
    vi.useFakeTimers();
    try {
      const done = svc
        .transfer({
          encryptedSecret,
          destination: DEST,
          createAccount: false,
          asset: "XLM",
          amount: new Decimal("10"),
          memo: null,
          feeXlm: new Decimal("0.0001"),
          beforeSend: async (hash) => void order.push(hash),
          ...over,
        })
        .then(
          (result) => ({ result, error: null }),
          (error: unknown) => ({ result: null, error }),
        );
      await vi.advanceTimersByTimeAsync(60_000); // the wait for Horizon to see it
      return { ...(await done), order, submit, tx: submit.mock.calls[0]?.[0] };
    } finally {
      vi.useRealTimers();
    }
  }
  const rejected = (transaction: string, operations?: string[]) =>
    Object.assign(new Error("Request failed with status code 400"), {
      response: { data: { extras: { result_codes: { transaction, operations } } } },
    });

  it("hands over the hash of the payment it then sends, and reports the fee it was charged", async () => {
    const { result, order, tx } = await send();
    const hash = tx!.hash().toString("hex");
    expect(order).toEqual([hash, "sent"]);
    expect(result).toMatchObject({ txHash: hash, ok: true, failure: null });
    expect(result!.feeXlm.toFixed(7)).toBe("0.0000100"); // charged, not the 0.0001 it bid
    expect(tx!.fee).toBe("1000");
    expect(tx!.operations).toMatchObject([
      { type: "payment", destination: DEST, amount: "10.0000000" },
    ]);
    expect(tx!.memo.type).toBe("none");
    const validFor = Number(tx!.timeBounds.maxTime) * 1000 - Date.now();
    expect(validFor).toBeLessThanOrEqual(30_000);
  });

  it("pays an issued asset from the issuer HeyPay takes it from", async () => {
    const { tx } = await send({ asset: "USDC", amount: new Decimal("2.5") });
    expect(tx!.operations).toMatchObject([
      {
        type: "payment",
        amount: "2.5000000",
        asset: { code: "USDC", issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" },
      },
    ]);
  });

  it("opens an account with the amount", async () => {
    const { tx } = await send({ createAccount: true });
    expect(tx!.operations).toMatchObject([
      { type: "createAccount", destination: DEST, startingBalance: "10.0000000" },
    ]);
  });

  it("carries a text memo or a number memo, as asked", async () => {
    const text = await send({ memo: { type: "text", value: "1234567" } });
    expect(text.tx!.memo.type).toBe("text");
    expect(String(text.tx!.memo.value)).toBe("1234567");
    const id = await send({ memo: { type: "id", value: "18446744073709551615" } });
    expect(id.tx!.memo).toMatchObject({ type: "id", value: "18446744073709551615" });
  });

  it("does not let the SDK look for a memo again, which would read like a lost answer", async () => {
    const { submit } = await send();
    expect(submit.mock.calls[0]![1]).toEqual({ skipMemoRequiredCheck: true });
  });

  it("reports a payment a ledger took and failed, with its fee", async () => {
    const { result } = await send(
      {},
      {
        submitError: rejected("tx_failed", ["op_no_trust"]),
        tx: { successful: false, fee_charged: "100" },
      },
    );
    expect(result).toMatchObject({ ok: false, failure: "op_no_trust" });
    expect(result!.feeXlm.toFixed(7)).toBe("0.0000100");
  });

  it("throws the reason when no ledger took it", async () => {
    const { error } = await send({}, { submitError: rejected("tx_bad_seq") });
    expect(error).not.toBeInstanceOf(TxOutcomeUnknownError);
    expect((error as Error).message).toMatch(/tx_bad_seq/);
  });

  it("looks a payment up when Horizon did not answer, and does not guess when it is not there", async () => {
    const timeout = new Error("timeout");
    const seen = await send(
      {},
      { submitError: timeout, tx: { successful: true, fee_charged: "100" } },
    );
    expect(seen.result).toMatchObject({ ok: true });
    for (const txError of [undefined, new Error("Horizon is down")]) {
      const { error, order } = await send({}, { submitError: timeout, txError });
      expect(error).toBeInstanceOf(TxOutcomeUnknownError);
      expect((error as TxOutcomeUnknownError).txHash).toBe(order[0]);
    }
  });

  it("sends nothing when the hash could not be written down", async () => {
    const { error, submit } = await send({
      beforeSend: async () => {
        throw new Error("no room");
      },
    });
    expect((error as Error).message).toBe("no room");
    expect(submit).not.toHaveBeenCalled();
  });
});

describe("WalletService.transferOutcome", () => {
  const HASH = "c".repeat(64);
  const SENT_BY = new Date("2026-12-30T00:00:00Z");

  function horizon(latestClose: string, tx?: unknown) {
    const ledgers = {
      order: () => ledgers,
      limit: () => ledgers,
      call: async () => ({ records: [{ closed_at: latestClose }] }),
    };
    const call = async () => {
      if (!tx) throw { name: "NotFoundError", response: { status: 404 } };
      return tx;
    };
    return createWalletService(
      fakeServer({
        ledgers: () => ledgers,
        transactions: () => ({ transaction: () => ({ call }) }),
      }),
      PASSPHRASE,
    );
  }

  it.each([true, false])(
    "reports what a ledger did with it (successful: %s)",
    async (successful) => {
      const svc = horizon("2026-12-30T00:00:05Z", { successful, fee_charged: "100" });
      const lookup = await svc.transferOutcome(HASH, SENT_BY);
      expect(lookup).toMatchObject({ state: "landed", result: { txHash: HASH, ok: successful } });
      if (lookup.state === "landed") expect(lookup.result.feeXlm.toFixed(7)).toBe("0.0000100");
    },
  );

  it("is expired only once a ledger closed after its last chance", async () => {
    // It can be taken for 30 seconds, and 60 more are allowed for clocks.
    const at = (close: string) => horizon(close).transferOutcome(HASH, SENT_BY);
    expect(await at("2026-12-30T00:01:29Z")).toEqual({ state: "pending" });
    expect(await at("2026-12-30T00:01:31Z")).toEqual({ state: "expired" });
  });
});

describe("WalletService.inspectAccount", () => {
  const OURS = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
  const native = { asset_type: "native", balance: "20.0000000" };
  const usdc = (issuer: string) => ({
    asset_type: "credit_alphanum4",
    asset_code: "USDC",
    asset_issuer: issuer,
    balance: "0.0000000",
  });
  const inspect = (loadAccount: () => Promise<unknown>) =>
    createWalletService(fakeServer({ loadAccount: vi.fn(loadAccount) }), PASSPHRASE).inspectAccount(
      "GABC",
    );

  it("tells what the account can be sent", async () => {
    const trusting = await inspect(async () => ({ balances: [native, usdc(OURS)], data_attr: {} }));
    expect(trusting).toMatchObject({ exists: true, memoRequired: false });
    expect([trusting.accepts("XLM"), trusting.accepts("USDC")]).toEqual([true, true]);

    const lookalike = usdc("GCKFBEIYV2U22IO2BJ4KVJOIP7XPWQGQFKKWXR6DOSJBV7STMAQSMTGG");
    const other = await inspect(async () => ({ balances: [native, lookalike], data_attr: {} }));
    expect([other.accepts("XLM"), other.accepts("USDC")]).toEqual([true, false]);
  });

  it("sees that its owner asks for a memo", async () => {
    const asks = await inspect(async () => ({
      balances: [native],
      data_attr: { "config.memo_required": "MQ==" },
    }));
    expect(asks.memoRequired).toBe(true);
  });

  it("says an account that is not on the network does not exist, and throws when it cannot tell", async () => {
    const missing = await inspect(async () => {
      throw { name: "NotFoundError", response: { status: 404 } };
    });
    expect(missing).toMatchObject({ exists: false, memoRequired: false });
    await expect(
      inspect(async () => {
        throw new Error("Horizon is down");
      }),
    ).rejects.toThrow("Horizon is down");
  });
});
