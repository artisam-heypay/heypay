import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { personalQr, PERSONAL_CODES } from "../../helpers/qrph";
import { Decimal } from "@/lib/money";
import {
  assertPaymongoKey,
  createPaymongoProvider,
  createPaymongoQrRail,
  createPaymongoTransferLookup,
  INSTAPAY_MAX_CENTAVOS,
  MAX_LOOKUP_PAGES,
  isRetryable,
  PaymongoAmbiguousError,
  PaymongoPreSendError,
  PaymongoRequestError,
  PaymongoResponseMismatchError,
  PaymongoTimeoutError,
  paymongoReferenceForm,
  toCentavos,
} from "@/server/rails/paymongo";
import { PayoutNotFoundError } from "@/server/rails/provider";
import type { LiveRates } from "@/server/rates/live";

type Call = { url: string; init: RequestInit };

function fakeFetch(...responses: Array<{ status: number; body: unknown }>) {
  const calls: Call[] = [];
  const queue = [...responses];
  const fetchImpl = vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    const next = queue.shift();
    if (!next) throw new Error("unexpected fetch");
    const body = typeof next.body === "string" ? next.body : JSON.stringify(next.body);
    return new Response(body, { status: next.status });
  });
  return { fetchImpl, calls };
}

const SECRET = "sk_test_abc";
const headersOf = (c: Call) => c.init.headers as Record<string, string>;

const rail = (fetchImpl: ReturnType<typeof fakeFetch>["fetchImpl"]) =>
  createPaymongoQrRail({ secretKey: SECRET, fetchImpl, retries: 1, retryBaseMs: 0 });

const payout = {
  ref: "TXN-ABCD1234",
  phpAmount: new Decimal("150.50"),
  qrString: "000201QR",
  payeeName: "ANA TESTER",
};

describe("PayMongo QR rail", () => {
  it("pays the raw code in centavos with the reference as idempotency key", async () => {
    const { fetchImpl, calls } = fakeFetch({
      status: 200,
      body: { data: { transfer_id: "tr_1", status: "pending" } },
    });

    const res = await rail(fetchImpl).createQrPayout(payout);

    expect(res.payoutRef).toBe("tr_1");
    const { url, init } = calls[0]!;
    expect(url).toBe("https://api.paymongo.com/v3/qr/mpm/execute");
    const headers = init.headers as Record<string, string>;
    expect(headers["Idempotency-Key"]).toBe("TXN-ABCD1234");
    expect(headers.Authorization).toBe(`Basic ${Buffer.from("sk_test_abc:").toString("base64")}`);
    expect(JSON.parse(init.body as string)).toEqual({
      qr_string: "000201QR",
      amount: 15050,
      metadata: { heypay_reference: "TXN-ABCD1234" },
    });
  });

  it("does not retry a code PayMongo refuses", async () => {
    const { fetchImpl } = fakeFetch({ status: 422, body: { errors: [] } });
    await expect(rail(fetchImpl).createQrPayout(payout)).rejects.toBeInstanceOf(
      PaymongoRequestError,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("keeps who the code pays out of what PayMongo says about it", async () => {
    const owner = { ...PERSONAL_CODES.gcash, name: "ANA TESTER" };
    const qrString = personalQr(owner);
    const { fetchImpl } = fakeFetch({
      status: 400,
      body: {
        errors: [
          {
            code: "parameter_invalid",
            detail: `${qrString} for Ana Tester, account ${owner.account}, is invalid`,
          },
        ],
      },
    });
    const err = await rail(fetchImpl)
      .createQrPayout({ ...payout, qrString })
      .catch((e: Error) => e);
    const { message } = err as Error;
    expect(message).toContain("parameter_invalid");
    for (const kept of [qrString, owner.account, /ana tester/i]) {
      expect(message).not.toMatch(kept);
    }
  });

  it("retries a 409 with the same key, since the first request may have gone through", async () => {
    const { fetchImpl, calls } = fakeFetch(
      { status: 409, body: { errors: [] } },
      { status: 200, body: { data: { transfer_id: "tr_1" } } },
    );
    const res = await rail(fetchImpl).createQrPayout(payout);
    expect(res.payoutRef).toBe("tr_1");
    const keys = calls.map((c) => (c.init.headers as Record<string, string>)["Idempotency-Key"]);
    expect(keys).toEqual(["TXN-ABCD1234", "TXN-ABCD1234"]);
  });

  it("refuses a fraction of a centavo before calling PayMongo", async () => {
    const { fetchImpl } = fakeFetch();
    await expect(
      rail(fetchImpl).createQrPayout({ ...payout, phpAmount: new Decimal("150.505") }),
    ).rejects.toThrow(/fraction of a centavo/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("treats an accepted transfer as still pending", async () => {
    const { fetchImpl } = fakeFetch({
      status: 200,
      body: { data: { id: "tr_1", status: "pending" } },
    });
    await expect(rail(fetchImpl).getPayoutStatus("tr_1")).resolves.toMatchObject({
      state: "PENDING",
    });
  });

  it("reports a succeeded transfer with the amount and fee in pesos", async () => {
    const { fetchImpl, calls } = fakeFetch({
      status: 200,
      body: {
        data: { id: "tr_1", status: "succeeded", amount: 15050, fee: 1000, currency: "PHP" },
      },
    });
    const status = await rail(fetchImpl).getPayoutStatus("tr_1");
    expect(calls[0]!.url).toBe("https://api.paymongo.com/v2/transfers/tr_1");
    expect(status.state).toBe("SETTLED");
    expect(status.netPhp?.toFixed(2)).toBe("150.50");
    expect(status.feePhp?.toFixed(2)).toBe("10.00");
  });

  it("reads a transfer wrapped in attributes too", async () => {
    const { fetchImpl } = fakeFetch({
      status: 200,
      body: {
        data: { id: "tr_1", attributes: { status: "succeeded", amount: 100, currency: "PHP" } },
      },
    });
    await expect(rail(fetchImpl).getPayoutStatus("tr_1")).resolves.toMatchObject({
      state: "SETTLED",
    });
  });

  it("reports a failed transfer with PayMongo's reason", async () => {
    const { fetchImpl } = fakeFetch({
      status: 200,
      body: {
        data: {
          id: "tr_1",
          status: "failed",
          currency: "PHP",
          provider_error_code: "account_not_found",
        },
      },
    });
    await expect(rail(fetchImpl).getPayoutStatus("tr_1")).resolves.toMatchObject({
      state: "FAILED",
      failureCode: "account_not_found",
    });
  });

  it("answers a cancel with the transfer's own status", async () => {
    const { fetchImpl, calls } = fakeFetch({
      status: 200,
      body: { data: { id: "tr_1", status: "pending" } },
    });
    await expect(rail(fetchImpl).cancelPayout("tr_1")).resolves.toMatchObject({
      state: "PENDING",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.method).toBeUndefined();
  });
});

describe("toCentavos", () => {
  it("converts whole centavos exactly", () => {
    expect(toCentavos(new Decimal("150.50"))).toBe(15050);
    expect(toCentavos(new Decimal("0.01"))).toBe(1);
    expect(toCentavos(new Decimal("49999.99"))).toBe(4999999);
    // 0.1 + 0.2 in floats is 0.30000000000000004; Decimal keeps it exact.
    expect(toCentavos(new Decimal("0.1").plus("0.2"))).toBe(30);
  });
  it("refuses zero, negative and sub-centavo amounts", () => {
    expect(() => toCentavos(new Decimal(0))).toThrow(/more than zero/);
    expect(() => toCentavos(new Decimal("-1"))).toThrow(/more than zero/);
    expect(() => toCentavos(new Decimal("1.001"))).toThrow(/fraction of a centavo/);
  });
});

const rates: LiveRates = {
  getRate: vi.fn(async () => ({
    asset: "XLM" as const,
    rate: new Decimal("13.5"),
    source: "COINSPH" as const,
  })),
};

const bank = { bankCode: "BDO", accountName: "Juan Dela Cruz", accountNumber: "001234567890" };
const source = { number: "0000000001", name: "HeyPay Inc." };
const merchantPayout = {
  ref: "TXN-ABCD1234",
  phpAmount: new Decimal("150.50"),
  bank,
  receiptEmail: "merchant@example.com",
};

const created = (id = "tr_abc123") => ({
  status: 201,
  body: {
    data: {
      id: "batch_tr_1",
      transfers: [{ id, status: "pending", amount: 15050, fee: 0, currency: "PHP" }],
    },
  },
});

const provider = (fetchImpl: ReturnType<typeof fakeFetch>["fetchImpl"], opts = {}) =>
  createPaymongoProvider({
    secretKey: SECRET,
    fetchImpl,
    rates,
    retries: 1,
    retryBaseMs: 0,
    sourceAccount: source,
    recoverByReference: false,
    ...opts,
  });

const ENV_KEYS = [
  "HEYPAY_TREASURY_PUBLIC_KEY",
  "PAYMENT_ASSETS",
  "STELLAR_NETWORK",
  "STELLAR_NETWORK_PASSPHRASE",
  "PAYMONGO_ALLOW_LIVE_ON_TESTNET",
  "USDC_ASSET_ISSUER",
  "USDT_ASSET_ISSUER",
  "PAYMONGO_SECRET_KEY",
  "PAYMONGO_SOURCE_ACCOUNT_NUMBER",
  "PAYMONGO_SOURCE_ACCOUNT_NAME",
  "PAYMONGO_SOURCE_ACCOUNT_BIC",
] as const;
let savedEnv: Record<string, string | undefined>;
beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe("PayMongo merchant rail", () => {
  describe("supportsAsset", () => {
    it("supports exactly the enabled assets that are configured", () => {
      process.env.STELLAR_NETWORK = "testnet";
      process.env.PAYMENT_ASSETS = "XLM,USDC";
      const p = provider(fakeFetch().fetchImpl);
      expect(p.supportsAsset("XLM")).toBe(true);
      expect(p.supportsAsset("USDC")).toBe(true);
      expect(p.supportsAsset("USDT")).toBe(false);
    });
    it("refuses an issued asset whose mainnet issuer is unset", () => {
      process.env.STELLAR_NETWORK = "mainnet";
      // .env.test pins the testnet passphrase, which outranks STELLAR_NETWORK.
      delete process.env.STELLAR_NETWORK_PASSPHRASE;
      process.env.PAYMENT_ASSETS = "XLM,USDC";
      delete process.env.USDC_ASSET_ISSUER;
      const p = provider(fakeFetch().fetchImpl);
      expect(p.supportsAsset("XLM")).toBe(true);
      expect(p.supportsAsset("USDC")).toBe(false);
      process.env.USDC_ASSET_ISSUER = "GISSUER";
      expect(p.supportsAsset("USDC")).toBe(true);
    });
  });

  describe("getDepositAddress", () => {
    it("is the HeyPay treasury with no memo", async () => {
      process.env.HEYPAY_TREASURY_PUBLIC_KEY = " GTREASURY ";
      await expect(provider(fakeFetch().fetchImpl).getDepositAddress("XLM")).resolves.toEqual({
        address: "GTREASURY",
        memo: null,
      });
    });
    it("refuses when the treasury is unset", async () => {
      delete process.env.HEYPAY_TREASURY_PUBLIC_KEY;
      await expect(provider(fakeFetch().fetchImpl).getDepositAddress("XLM")).rejects.toThrow(
        "HEYPAY_TREASURY_PUBLIC_KEY is not set",
      );
    });
  });

  it("quotes from the live rate, valid for 90 seconds", async () => {
    const before = Date.now();
    const q = await provider(fakeFetch().fetchImpl).getQuote({
      sell: "XLM",
      buy: "PHP",
      phpAmount: new Decimal("135"),
    });
    expect(q.asset).toBe("XLM");
    expect(q.rate.toString()).toBe("13.5");
    expect(q.assetAmount.toString()).toBe("10");
    expect(q.source).toBe("COINSPH");
    const ttl = q.expiresAt.getTime() - before;
    expect(ttl).toBeGreaterThanOrEqual(90_000);
    expect(ttl).toBeLessThan(91_000);
  });

  describe("createPayout", () => {
    it("sends one InstaPay batch transfer with the reference as idempotency key", async () => {
      const { fetchImpl, calls } = fakeFetch(created());

      const res = await provider(fetchImpl).createPayout(merchantPayout);

      expect(res.payoutRef).toBe("tr_abc123");
      expect(calls).toHaveLength(1);
      const { url, init } = calls[0]!;
      expect(url).toBe("https://api.paymongo.com/v2/batch_transfers");
      expect(init.method).toBe("POST");
      const headers = headersOf(calls[0]!);
      expect(headers["Idempotency-Key"]).toBe("TXN-ABCD1234");
      expect(headers.Authorization).toBe(`Basic ${Buffer.from(`${SECRET}:`).toString("base64")}`);
      expect(headers["Content-Type"]).toBe("application/json");
      expect(JSON.parse(init.body as string)).toEqual({
        transfers: [
          {
            source_account: { number: "0000000001", name: "HeyPay Inc.", bic: "PAEYPHM2XXX" },
            destination_account: {
              number: "001234567890",
              name: "Juan Dela Cruz",
              bic: "BNORPHMMXXX",
            },
            amount: 15050,
            currency: "PHP",
            provider: "instapay",
            reference_number: "TXN-ABCD1234",
            description: "HeyPay payment TXN-ABCD1234",
            metadata: { heypay_reference: "TXN-ABCD1234" },
          },
        ],
      });
    });

    it.each([
      ["another payment", { metadata: { heypay_reference: "TXN-OTHER" } }],
      ["another bank", { destination_account: { bic: "OTHRPHM2XXX" } }],
      ["another account", { destination_account: { number: "009999999999" } }],
    ])("does not take a transfer PayMongo answers with for %s", async (_, wrong) => {
      const answer = created();
      Object.assign(answer.body.data.transfers[0]!, wrong);
      const { fetchImpl } = fakeFetch(answer);
      await expect(provider(fetchImpl).createPayout(merchantPayout)).rejects.toBeInstanceOf(
        PaymongoResponseMismatchError,
      );
    });

    it("maps an e-wallet to its BIC with the mobile number as account", async () => {
      const { fetchImpl, calls } = fakeFetch(created());
      await provider(fetchImpl).createPayout({
        ...merchantPayout,
        bank: { bankCode: "GCASH", accountName: "Juan", accountNumber: "09171234567" },
      });
      const sent = JSON.parse(calls[0]!.init.body as string);
      expect(sent.transfers[0].destination_account).toEqual({
        number: "09171234567",
        name: "Juan",
        bic: "GXCHPHM2XXX",
      });
    });

    it("reads the source account from the environment, BIC defaulting to PayMongo's", async () => {
      process.env.PAYMONGO_SOURCE_ACCOUNT_NUMBER = " 1112223334 ";
      process.env.PAYMONGO_SOURCE_ACCOUNT_NAME = "HeyPay Env";
      delete process.env.PAYMONGO_SOURCE_ACCOUNT_BIC;
      const { fetchImpl, calls } = fakeFetch(created(), created());
      const p = provider(fetchImpl, { sourceAccount: undefined });
      await p.createPayout(merchantPayout);
      expect(JSON.parse(calls[0]!.init.body as string).transfers[0].source_account).toEqual({
        number: "1112223334",
        name: "HeyPay Env",
        bic: "PAEYPHM2XXX",
      });
      process.env.PAYMONGO_SOURCE_ACCOUNT_BIC = "OTHRPHM2XXX";
      await p.createPayout(merchantPayout);
      expect(JSON.parse(calls[1]!.init.body as string).transfers[0].source_account.bic).toBe(
        "OTHRPHM2XXX",
      );
    });

    it("refuses loudly, without calling PayMongo, when the source account is not configured", async () => {
      delete process.env.PAYMONGO_SOURCE_ACCOUNT_NUMBER;
      delete process.env.PAYMONGO_SOURCE_ACCOUNT_NAME;
      const { fetchImpl } = fakeFetch();
      await expect(
        provider(fetchImpl, { sourceAccount: undefined }).createPayout(merchantPayout),
      ).rejects.toThrow(
        "PayMongo payouts need PAYMONGO_SOURCE_ACCOUNT_NUMBER and PAYMONGO_SOURCE_ACCOUNT_NAME set",
      );
      process.env.PAYMONGO_SOURCE_ACCOUNT_NUMBER = "1112223334";
      await expect(
        provider(fetchImpl, { sourceAccount: undefined }).createPayout(merchantPayout),
      ).rejects.toThrow("PayMongo payouts need PAYMONGO_SOURCE_ACCOUNT_NAME set");
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("refuses a bank PayMongo cannot pay", async () => {
      const { fetchImpl } = fakeFetch();
      await expect(
        provider(fetchImpl).createPayout({
          ...merchantPayout,
          bank: { ...bank, bankCode: "NOT_A_BANK" },
        }),
      ).rejects.toThrow("PayMongo cannot pay out to bank code NOT_A_BANK");
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("refuses a blank account number or name", async () => {
      const { fetchImpl } = fakeFetch();
      await expect(
        provider(fetchImpl).createPayout({
          ...merchantPayout,
          bank: { ...bank, accountNumber: " " },
        }),
      ).rejects.toThrow(/missing the merchant's account number or name/);
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it.each(["0", "-5", "150.505"])("refuses amount %s before calling PayMongo", async (amount) => {
      const { fetchImpl } = fakeFetch();
      await expect(
        provider(fetchImpl).createPayout({ ...merchantPayout, phpAmount: new Decimal(amount) }),
      ).rejects.toThrow(/PayMongo payout amount/);
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("refuses without a secret key, and refuses a public key", async () => {
      delete process.env.PAYMONGO_SECRET_KEY;
      const { fetchImpl } = fakeFetch();
      await expect(
        createPaymongoProvider({ fetchImpl, rates, sourceAccount: source }).createPayout(
          merchantPayout,
        ),
      ).rejects.toThrow("PAYMONGO_SECRET_KEY is not set");
      await expect(
        createPaymongoProvider({
          secretKey: "pk_live_public",
          fetchImpl,
          rates,
          sourceAccount: source,
        }).createPayout(merchantPayout),
      ).rejects.toThrow(/not a secret key/);
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("does not retry a 4xx refusal", async () => {
      const { fetchImpl } = fakeFetch({
        status: 422,
        body: { errors: [{ code: "unprocessable_entity", detail: "source_account: not found" }] },
      });
      const err = await provider(fetchImpl)
        .createPayout(merchantPayout)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoRequestError);
      expect((err as PaymongoRequestError).status).toBe(422);
      expect((err as PaymongoRequestError).code).toBe("unprocessable_entity");
      expect((err as Error).message).toBe(
        "PayMongo /v2/batch_transfers rejected (422): unprocessable_entity: source_account: not found",
      );
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it.each([409, 429, 500, 503])("retries a %i with the same idempotency key", async (status) => {
      const { fetchImpl, calls } = fakeFetch({ status, body: { errors: [] } }, created());
      const res = await provider(fetchImpl).createPayout(merchantPayout);
      expect(res.payoutRef).toBe("tr_abc123");
      expect(calls.map((c) => headersOf(c)["Idempotency-Key"])).toEqual([
        "TXN-ABCD1234",
        "TXN-ABCD1234",
      ]);
      expect(calls[0]!.init.body).toBe(calls[1]!.init.body);
    });

    it("keeps keys and account numbers out of a refusal's message", async () => {
      const { fetchImpl } = fakeFetch({
        status: 400,
        body: {
          errors: [
            {
              code: "invalid_destination_account",
              detail: `account 001234567890 rejected for ${SECRET} and sk_live_SomeOtherKey123`,
            },
          ],
        },
      });
      const err = (await provider(fetchImpl)
        .createPayout(merchantPayout)
        .catch((e: unknown) => e)) as Error;
      expect(err.message).toContain("invalid_destination_account");
      expect(err.message).toContain("****7890");
      expect(err.message).not.toContain(SECRET);
      expect(err.message).not.toContain("sk_live_");
      expect(err.message).not.toContain("001234567890");
      expect(err.message).not.toContain(Buffer.from(`${SECRET}:`).toString("base64"));
    });

    it("does not echo a refusal body that is not PayMongo's error shape", async () => {
      const { fetchImpl } = fakeFetch({ status: 401, body: "<html>sk_test_abc</html>" });
      const err = (await provider(fetchImpl)
        .createPayout(merchantPayout)
        .catch((e: unknown) => e)) as Error;
      expect(err.message).toBe("PayMongo /v2/batch_transfers rejected (401): no error details");
    });

    it("does not echo a 5xx or non-JSON body", async () => {
      const { fetchImpl } = fakeFetch(
        { status: 502, body: `bad gateway ${SECRET}` },
        { status: 201, body: `not json ${SECRET}` },
      );
      const err = (await provider(fetchImpl)
        .createPayout(merchantPayout)
        .catch((e: unknown) => e)) as Error;
      expect(err.message).toBe(
        "PayMongo /v2/batch_transfers answered 201 with a body that is not JSON",
      );
      expect(err.message).not.toContain(SECRET);
    });

    it("refuses an answer without a tr_ transfer id", async () => {
      const { fetchImpl } = fakeFetch(
        { status: 201, body: { data: { id: "batch_tr_1", transfers: [] } } },
        { status: 201, body: { data: { id: "batch_tr_1", transfers: [{ id: "batch_tr_1" }] } } },
      );
      await expect(provider(fetchImpl).createPayout(merchantPayout)).rejects.toThrow();
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });
  });

  describe("getPayoutStatus", () => {
    it("reads the transfer by id and keeps a pending one pending", async () => {
      const { fetchImpl, calls } = fakeFetch({
        status: 200,
        body: { data: { id: "tr_abc123", status: "pending", amount: 15050 } },
      });
      await expect(provider(fetchImpl).getPayoutStatus("tr_abc123")).resolves.toMatchObject({
        state: "PENDING",
        railStatus: "pending",
      });
      expect(calls[0]!.url).toBe("https://api.paymongo.com/v2/transfers/tr_abc123");
      expect(calls[0]!.init.method).toBeUndefined();
    });

    it("reports a succeeded transfer with the net amount and fee in pesos", async () => {
      const { fetchImpl } = fakeFetch({
        status: 200,
        body: {
          data: {
            id: "tr_abc123",
            status: "succeeded",
            amount: 15050,
            fee: "800",
            currency: "PHP",
          },
        },
      });
      const status = await provider(fetchImpl).getPayoutStatus("tr_abc123");
      expect(status.state).toBe("SETTLED");
      expect(status.netPhp?.toFixed(2)).toBe("150.50");
      expect(status.feePhp?.toFixed(2)).toBe("8.00");
    });

    it("reports a failed transfer with PayMongo's failure code", async () => {
      const { fetchImpl } = fakeFetch({
        status: 200,
        body: {
          data: {
            id: "tr_abc123",
            status: "failed",
            currency: "PHP",
            provider_error_code: "invalid_destination_account",
          },
        },
      });
      await expect(provider(fetchImpl).getPayoutStatus("tr_abc123")).resolves.toMatchObject({
        state: "FAILED",
        failureCode: "invalid_destination_account",
      });
    });

    it("escapes the payout ref in the path", async () => {
      const { fetchImpl, calls } = fakeFetch({
        status: 200,
        body: { data: { id: "tr_1/../wallets", status: "pending" } },
      });
      await provider(fetchImpl).getPayoutStatus("tr_1/../wallets");
      expect(calls[0]!.url).toBe("https://api.paymongo.com/v2/transfers/tr_1%2F..%2Fwallets");
    });
  });

  it("answers a cancel with the transfer's own status, sending nothing", async () => {
    const { fetchImpl, calls } = fakeFetch({
      status: 200,
      body: { data: { id: "tr_abc123", status: "succeeded", amount: 15050, currency: "PHP" } },
    });
    await expect(provider(fetchImpl).cancelPayout("tr_abc123")).resolves.toMatchObject({
      state: "SETTLED",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.paymongo.com/v2/transfers/tr_abc123");
    expect(calls[0]!.init.method).toBeUndefined();
  });
});

/** How settle.ts decides a payout failure is safe to refund (kept in step with isDefinitivePayoutRejection). */
const settleWouldRefund = (err: unknown): boolean =>
  (err instanceof PaymongoRequestError &&
    err.status >= 400 &&
    err.status < 500 &&
    err.status !== 409 &&
    err.status !== 429) ||
  (err instanceof Error && "definitivePreSend" in err && err.definitivePreSend === true);

const onMainnet = () => {
  process.env.STELLAR_NETWORK = "mainnet";
  delete process.env.STELLAR_NETWORK_PASSPHRASE;
};

/** A listed transfer as GET /v2/transfers returns it. */
const listed = (over: Record<string, unknown> = {}) => ({
  id: "tr_found1",
  amount: 15050,
  fee: "800",
  currency: "PHP",
  status: "pending",
  reference_number: "TXN ABCD1234",
  destination_account: { number: "001234567890", name: "Juan Dela Cruz", bic: "BNORPHMMXXX" },
  metadata: { heypay_reference: "TXN-ABCD1234" },
  ...over,
});
const list = (...data: unknown[]) => ({ status: 200, body: { has_more: false, data } });

describe("PayMongo round 2 hardening", () => {
  beforeEach(() => {
    process.env.STELLAR_NETWORK = "testnet";
    delete process.env.STELLAR_NETWORK_PASSPHRASE;
    delete process.env.PAYMONGO_ALLOW_LIVE_ON_TESTNET;
  });

  describe("per-request timeout", () => {
    // Never answers; rejects only when its signal aborts, as fetch does.
    const hangingFetch = () =>
      vi.fn(
        (_url: string, init: RequestInit = {}) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            );
          }),
      );

    it("aborts a hung request, retries it with the same key, and reports a timeout", async () => {
      const fetchImpl = hangingFetch();
      const err = await provider(fetchImpl, { timeoutMs: 20 })
        .createPayout(merchantPayout)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoTimeoutError);
      expect((err as Error).message).toBe(
        "PayMongo /v2/batch_transfers did not answer within 20ms",
      );
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      const signal = fetchImpl.mock.calls[0]![1]!.signal!;
      expect(signal.aborted).toBe(true);
      const keys = fetchImpl.mock.calls.map(
        (c) => (c[1]!.headers as Record<string, string>)["Idempotency-Key"],
      );
      expect(keys).toEqual(["TXN-ABCD1234", "TXN-ABCD1234"]);
      // The payout may have gone through: never a refund.
      expect(settleWouldRefund(err)).toBe(false);
      expect(isRetryable(err)).toBe(true);
    });

    it("also bounds a status read", async () => {
      const fetchImpl = hangingFetch();
      await expect(
        provider(fetchImpl, { timeoutMs: 20, retries: 0 }).getPayoutStatus("tr_1"),
      ).rejects.toBeInstanceOf(PaymongoTimeoutError);
    });

    it("recovers from a timeout when the next attempt answers", async () => {
      let n = 0;
      const fetchImpl = vi.fn((_url: string, init: RequestInit = {}) => {
        n += 1;
        if (n === 1) {
          return new Promise<Response>((_r, reject) =>
            init.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
          );
        }
        return Promise.resolve(new Response(JSON.stringify(created().body), { status: 201 }));
      });
      const res = await provider(fetchImpl, { timeoutMs: 20 }).createPayout(merchantPayout);
      expect(res.payoutRef).toBe("tr_abc123");
    });

    it("keeps a network error's details out of the message", async () => {
      const fetchImpl = vi.fn(async () => {
        throw new TypeError(`connect failed for ${SECRET} 001234567890`);
      });
      const err = (await provider(fetchImpl, { retries: 0 })
        .createPayout(merchantPayout)
        .catch((e: unknown) => e)) as Error;
      expect(err.message).toMatch(/^PayMongo \/v2\/batch_transfers could not be reached/);
      expect(err.message).not.toContain(SECRET);
      expect(err.message).not.toContain("001234567890");
      expect(settleWouldRefund(err)).toBe(false);
    });
  });

  describe("keys and networks", () => {
    it("refuses a test key on mainnet before sending anything", async () => {
      onMainnet();
      const { fetchImpl } = fakeFetch();
      const err = await provider(fetchImpl)
        .createPayout(merchantPayout)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoPreSendError);
      expect((err as Error).message).toMatch(/must be a live key/);
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(settleWouldRefund(err)).toBe(true);
    });

    it("refuses a test key on mainnet for a QR payout and a status read too", async () => {
      onMainnet();
      const { fetchImpl } = fakeFetch();
      await expect(rail(fetchImpl).createQrPayout(payout)).rejects.toThrow(/must be a live key/);
      await expect(rail(fetchImpl).getPayoutStatus("tr_1")).rejects.toThrow(/must be a live key/);
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("sends with a live key on mainnet", async () => {
      onMainnet();
      const { fetchImpl, calls } = fakeFetch(created());
      await provider(fetchImpl, { secretKey: "sk_live_abc" }).createPayout(merchantPayout);
      expect(headersOf(calls[0]!).Authorization).toBe(
        `Basic ${Buffer.from("sk_live_abc:").toString("base64")}`,
      );
    });

    it("refuses a live key off mainnet unless PAYMONGO_ALLOW_LIVE_ON_TESTNET=true", async () => {
      const { fetchImpl } = fakeFetch(created());
      const p = provider(fetchImpl, { secretKey: "sk_live_abc" });
      await expect(p.createPayout(merchantPayout)).rejects.toThrow(/live key off Stellar mainnet/);
      expect(fetchImpl).not.toHaveBeenCalled();
      process.env.PAYMONGO_ALLOW_LIVE_ON_TESTNET = " true ";
      await expect(p.createPayout(merchantPayout)).resolves.toMatchObject({
        payoutRef: "tr_abc123",
      });
    });

    it("assertPaymongoKey covers each case", () => {
      expect(() => assertPaymongoKey("")).toThrow("PAYMONGO_SECRET_KEY is not set");
      expect(() => assertPaymongoKey("pk_live_x")).toThrow(/not a secret key/);
      expect(() => assertPaymongoKey("sk_test_x")).not.toThrow();
      onMainnet();
      expect(() => assertPaymongoKey("sk_test_x")).toThrow(PaymongoPreSendError);
      expect(() => assertPaymongoKey("sk_live_x")).not.toThrow();
    });
  });

  describe("pre-send refusals", () => {
    const refusals: Array<[string, Parameters<ReturnType<typeof provider>["createPayout"]>[0]]> = [
      ["unknown bank", { ...merchantPayout, bank: { ...bank, bankCode: "NOPE" } }],
      ["inherited bank key", { ...merchantPayout, bank: { ...bank, bankCode: "constructor" } }],
      ["blank account number", { ...merchantPayout, bank: { ...bank, accountNumber: "  " } }],
      ["blank account name", { ...merchantPayout, bank: { ...bank, accountName: "" } }],
      ["zero amount", { ...merchantPayout, phpAmount: new Decimal(0) }],
      ["sub-centavo amount", { ...merchantPayout, phpAmount: new Decimal("1.005") }],
      ["non-finite amount", { ...merchantPayout, phpAmount: new Decimal(Infinity) }],
      ["NaN amount", { ...merchantPayout, phpAmount: new Decimal(NaN) }],
    ];

    it.each(refusals)("refuses %s as definitive, unretried and unsent", async (_label, input) => {
      const { fetchImpl } = fakeFetch();
      const err = await provider(fetchImpl, { recoverByReference: true })
        .createPayout(input)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoPreSendError);
      expect((err as PaymongoPreSendError).definitivePreSend).toBe(true);
      expect(isRetryable(err)).toBe(false);
      expect(settleWouldRefund(err)).toBe(true);
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("refuses a missing source account as definitive", async () => {
      delete process.env.PAYMONGO_SOURCE_ACCOUNT_NUMBER;
      delete process.env.PAYMONGO_SOURCE_ACCOUNT_NAME;
      const { fetchImpl } = fakeFetch();
      const err = await provider(fetchImpl, { sourceAccount: undefined })
        .createPayout(merchantPayout)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoPreSendError);
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("pays exactly ₱50,000.00 over InstaPay and refuses a centavo more", async () => {
      expect(INSTAPAY_MAX_CENTAVOS).toBe(5_000_000);
      const { fetchImpl, calls } = fakeFetch({
        status: 201,
        body: { data: { id: "batch_tr_1", transfers: [{ id: "tr_big", amount: 5_000_000 }] } },
      });
      const p = provider(fetchImpl);
      await expect(
        p.createPayout({ ...merchantPayout, phpAmount: new Decimal("50000.00") }),
      ).resolves.toMatchObject({ payoutRef: "tr_big" });
      const err = await p
        .createPayout({ ...merchantPayout, phpAmount: new Decimal("50000.01") })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoPreSendError);
      expect((err as Error).message).toMatch(/over InstaPay's ₱50,000\.00 limit/);
      expect(calls).toHaveLength(1);
    });

    it("leaves larger PESONet payouts alone", async () => {
      const { fetchImpl, calls } = fakeFetch({
        status: 201,
        body: { data: { id: "batch_tr_1", transfers: [{ id: "tr_big", amount: 10_000_000 }] } },
      });
      await provider(fetchImpl, { transferProvider: "pesonet" }).createPayout({
        ...merchantPayout,
        phpAmount: new Decimal("100000"),
      });
      expect(JSON.parse(calls[0]!.init.body as string).transfers[0].provider).toBe("pesonet");
    });
  });

  describe("retries and ambiguity", () => {
    it("replays a 409 with the same key and body", async () => {
      const { fetchImpl, calls } = fakeFetch(
        { status: 409, body: { errors: [{ code: "idempotency_in_progress" }] } },
        created(),
      );
      await expect(provider(fetchImpl).createPayout(merchantPayout)).resolves.toMatchObject({
        payoutRef: "tr_abc123",
      });
      expect(calls[0]!.init.body).toBe(calls[1]!.init.body);
    });

    it("never reports a final 409 as a refusal that is safe to refund", async () => {
      const { fetchImpl } = fakeFetch(
        { status: 409, body: { errors: [] } },
        { status: 409, body: { errors: [] } },
      );
      const err = await provider(fetchImpl)
        .createPayout(merchantPayout)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoAmbiguousError);
      expect(settleWouldRefund(err)).toBe(false);
    });

    it("keeps a refusal that follows a 429 definitive: a rate limit processed nothing", async () => {
      const { fetchImpl } = fakeFetch(
        { status: 429, body: { errors: [] } },
        { status: 422, body: { errors: [{ code: "unprocessable_entity" }] } },
      );
      const err = await provider(fetchImpl)
        .createPayout(merchantPayout)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoRequestError);
      expect(settleWouldRefund(err)).toBe(true);
    });

    it.each([
      ["5xx", { status: 502, body: "bad gateway" }],
      ["malformed 2xx", { status: 201, body: { data: { transfers: [] } } }],
      ["non-JSON 2xx", { status: 201, body: "<html>" }],
    ])("turns a 4xx after a %s into an ambiguous error, never a refund", async (_l, first) => {
      const { fetchImpl } = fakeFetch(first, {
        status: 422,
        body: { errors: [{ code: "unprocessable_entity" }] },
      });
      const err = await provider(fetchImpl)
        .createPayout(merchantPayout)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoAmbiguousError);
      expect(err).not.toBeInstanceOf(PaymongoRequestError);
      expect((err as PaymongoAmbiguousError).cause).toBeInstanceOf(PaymongoRequestError);
      expect(settleWouldRefund(err)).toBe(false);
    });

    it("does the same on the QR rail", async () => {
      const { fetchImpl } = fakeFetch(
        { status: 500, body: {} },
        { status: 400, body: { errors: [{ code: "qr_expired" }] } },
      );
      const err = await rail(fetchImpl)
        .createQrPayout(payout)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoAmbiguousError);
      expect(settleWouldRefund(err)).toBe(false);
    });

    it("retries a 5xx and a 429 until PayMongo answers", async () => {
      const { fetchImpl } = fakeFetch(
        { status: 503, body: {} },
        { status: 429, body: { errors: [] } },
        created(),
      );
      await expect(
        provider(fetchImpl, { retries: 2 }).createPayout(merchantPayout),
      ).resolves.toMatchObject({ payoutRef: "tr_abc123" });
      expect(fetchImpl).toHaveBeenCalledTimes(3);
    });
  });

  describe("strict answers", () => {
    it.each([
      ["two transfers", [{ id: "tr_a" }, { id: "tr_b" }]],
      ["no transfers", []],
      ["a batch id as transfer id", [{ id: "batch_tr_1" }]],
      ["an id with odd characters", [{ id: "tr_a/../b" }]],
      ["a negative amount", [{ id: "tr_a", amount: -1 }]],
      ["a fractional amount", [{ id: "tr_a", amount: 15050.5 }]],
      ["a non-numeric amount", [{ id: "tr_a", amount: "lots" }]],
    ])("refuses a 201 with %s", async (_l, transfers) => {
      const bad = { status: 201, body: { data: { id: "batch_tr_1", transfers } } };
      const { fetchImpl } = fakeFetch(bad, bad);
      const err = await provider(fetchImpl)
        .createPayout(merchantPayout)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect(settleWouldRefund(err)).toBe(false);
    });

    it("refuses a 201 without a batch id", async () => {
      const bad = { status: 201, body: { data: { transfers: [{ id: "tr_a" }] } } };
      const { fetchImpl } = fakeFetch(bad, bad);
      await expect(provider(fetchImpl).createPayout(merchantPayout)).rejects.toThrow();
    });

    it("accepts PayMongo's btr_ batch ids as well as batch_tr_", async () => {
      const { fetchImpl } = fakeFetch({
        status: 201,
        body: { data: { id: "btr_x", transfers: [{ id: "tr_a", amount: "15050", fee: "800" }] } },
      });
      await expect(provider(fetchImpl).createPayout(merchantPayout)).resolves.toMatchObject({
        payoutRef: "tr_a",
      });
    });

    it("stops, without retrying, on a transfer for another amount or currency", async () => {
      for (const t of [
        { id: "tr_a", amount: 15051 },
        { id: "tr_a", amount: 15050, currency: "USD" },
      ]) {
        const { fetchImpl } = fakeFetch({
          status: 201,
          body: { data: { id: "batch_tr_1", transfers: [t] } },
        });
        const err = await provider(fetchImpl)
          .createPayout(merchantPayout)
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(PaymongoResponseMismatchError);
        expect(isRetryable(err)).toBe(false);
        expect(settleWouldRefund(err)).toBe(false);
        expect(fetchImpl).toHaveBeenCalledTimes(1);
      }
    });

    it.each([
      ["negative", -5],
      ["fractional", 1.5],
      ["non-numeric", "abc"],
      ["infinite", "Infinity"],
      ["unsafe", 2 ** 60],
    ])(
      "fails a status read whose amount is %s rather than settle NaN pesos",
      async (_l, amount) => {
        const { fetchImpl } = fakeFetch({
          status: 200,
          body: { data: { status: "succeeded", amount } },
        });
        await expect(provider(fetchImpl, { retries: 0 }).getPayoutStatus("tr_1")).rejects.toThrow();
      },
    );

    it("drops a malformed fee instead of reporting NaN, keeping the outcome", async () => {
      const { fetchImpl } = fakeFetch(
        {
          status: 200,
          body: {
            data: { id: "tr_1", status: "succeeded", amount: 15050, fee: "-3", currency: "PHP" },
          },
        },
        {
          status: 200,
          body: {
            data: { id: "tr_1", status: "succeeded", amount: 15050, fee: "8.00", currency: "PHP" },
          },
        },
      );
      const p = provider(fetchImpl, { retries: 0 });
      for (let i = 0; i < 2; i++) {
        const status = await p.getPayoutStatus("tr_1");
        expect(status.state).toBe("SETTLED");
        expect(status.netPhp?.toFixed(2)).toBe("150.50");
        expect(status.feePhp).toBeUndefined();
      }
    });

    it("refuses a transfer reported in another currency", async () => {
      const { fetchImpl } = fakeFetch({
        status: 200,
        body: { data: { id: "tr_1", status: "succeeded", amount: 15050, currency: "USD" } },
      });
      await expect(
        provider(fetchImpl, { retries: 0 }).getPayoutStatus("tr_1"),
      ).rejects.toBeInstanceOf(PaymongoResponseMismatchError);
    });
  });

  describe("redaction", () => {
    const basic = Buffer.from(`${SECRET}:`).toString("base64");

    it("keeps Basic credentials, keys and both account holders out of a 4xx message", async () => {
      const detail =
        `Authorization: Basic ${basic} / basic ${Buffer.from("sk_live_Other:").toString("base64")} ` +
        `for JUAN DELA CRUZ (001234567890) from HeyPay Inc. 0000000001 key ${SECRET}`;
      const { fetchImpl } = fakeFetch({
        status: 400,
        body: { errors: [{ code: "invalid_destination_account", detail }] },
      });
      const err = (await provider(fetchImpl)
        .createPayout(merchantPayout)
        .catch((e: unknown) => e)) as Error;
      expect(err.message).toContain("invalid_destination_account");
      for (const leak of [
        basic,
        Buffer.from("sk_live_Other:").toString("base64"),
        SECRET,
        "JUAN DELA CRUZ",
        "Juan Dela Cruz",
        "HeyPay Inc.",
        "001234567890",
        "0000000001",
      ]) {
        expect(err.message).not.toContain(leak);
      }
      expect(err.message).toContain("Basic [redacted]");
      expect(err.message).toContain("****7890");
    });

    it("redacts the error code too", async () => {
      const { fetchImpl } = fakeFetch({
        status: 400,
        body: { errors: [{ code: `bad_${SECRET}`, detail: "x" }] },
      });
      const err = (await provider(fetchImpl)
        .createPayout(merchantPayout)
        .catch((e: unknown) => e)) as PaymongoRequestError;
      expect(err.code).not.toContain(SECRET);
      expect(err.message).not.toContain(SECRET);
    });
  });

  describe("recovery by reference", () => {
    const recovering = (fetchImpl: ReturnType<typeof fakeFetch>["fetchImpl"], opts = {}) =>
      provider(fetchImpl, { recoverByReference: true, ...opts });
    const retryPayout = { ...merchantPayout, isRetry: true };

    it("stores references with hyphens as spaces", () => {
      expect(paymongoReferenceForm("TXN-ABCD1234")).toBe("TXN ABCD1234");
    });

    it("looks a retry's reference up first, and sends when PayMongo has no transfer for it", async () => {
      const { fetchImpl, calls } = fakeFetch(list(), list(), created());
      const res = await recovering(fetchImpl).createPayout(retryPayout);
      expect(res.payoutRef).toBe("tr_abc123");
      expect(calls.map((c) => [c.init.method ?? "GET", c.url])).toEqual([
        ["GET", "https://api.paymongo.com/v2/transfers?reference_number=TXN+ABCD1234&limit=100"],
        ["GET", "https://api.paymongo.com/v2/transfers?reference_number=TXN-ABCD1234&limit=100"],
        ["POST", "https://api.paymongo.com/v2/batch_transfers"],
      ]);
    });

    it("sends nothing when only an existing payout will do and there is none", async () => {
      const { fetchImpl, calls } = fakeFetch(list(), list());
      await expect(
        recovering(fetchImpl).createPayout({ ...retryPayout, onlyExisting: true }),
      ).rejects.toBeInstanceOf(PayoutNotFoundError);
      expect(calls.map((c) => c.init.method ?? "GET")).toEqual(["GET", "GET"]);
    });

    it("returns the transfer an earlier run created instead of paying again", async () => {
      const { fetchImpl, calls } = fakeFetch(
        list(listed({ id: "tr_other", metadata: { heypay_reference: "TXN-ZZZZ" } }), listed()),
      );
      const res = await recovering(fetchImpl).createPayout(retryPayout);
      expect(res.payoutRef).toBe("tr_found1");
      expect(calls).toHaveLength(1);
    });

    it("matches on the normalized reference_number when metadata is missing", async () => {
      const { fetchImpl } = fakeFetch(list(listed({ metadata: undefined })));
      await expect(recovering(fetchImpl).createPayout(retryPayout)).resolves.toMatchObject({
        payoutRef: "tr_found1",
      });
    });

    it.each([
      ["another amount", { amount: 15000 }],
      ["another currency", { currency: "USD" }],
      ["another bank", { destination_account: { number: "001234567890", bic: "BOPIPHMMXXX" } }],
      [
        "another account at the same bank",
        { destination_account: { number: "009999999999", bic: "BNORPHMMXXX" } },
      ],
      [
        "an account sharing only the last 4 digits",
        { destination_account: { number: "999934567890", bic: "BNORPHMMXXX" } },
      ],
      [
        "a masked account with other last 4 digits",
        { destination_account: { number: "********1111", bic: "BNORPHMMXXX" } },
      ],
      ["no account number", { destination_account: { bic: "BNORPHMMXXX" } }],
      ["no tr_ id", { id: "batch_tr_1" }],
    ])("stops for a person when the match has %s", async (_l, over) => {
      const { fetchImpl, calls } = fakeFetch(list(listed(over)));
      const err = await recovering(fetchImpl)
        .createPayout(retryPayout)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoResponseMismatchError);
      expect(settleWouldRefund(err)).toBe(false);
      expect(calls).toHaveLength(1);
    });

    it("stops for a person when two transfers carry the reference", async () => {
      const { fetchImpl } = fakeFetch(list(listed(), listed({ id: "tr_found2" })));
      await expect(recovering(fetchImpl).createPayout(retryPayout)).rejects.toBeInstanceOf(
        PaymongoResponseMismatchError,
      );
    });

    it("sends nothing on a retry whose lookup fails, leaving the outcome unknown", async () => {
      const { fetchImpl, calls } = fakeFetch({ status: 500, body: {} }, { status: 500, body: {} });
      const err = await recovering(fetchImpl)
        .createPayout(retryPayout)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoAmbiguousError);
      expect(settleWouldRefund(err)).toBe(false);
      expect(calls.every((c) => c.init.method === undefined)).toBe(true);
    });

    it("finds the transfer an ambiguous send created", async () => {
      const { fetchImpl } = fakeFetch(
        { status: 502, body: {} },
        { status: 502, body: {} },
        list(listed({ id: "tr_late" })),
      );
      await expect(recovering(fetchImpl).createPayout(merchantPayout)).resolves.toMatchObject({
        payoutRef: "tr_late",
      });
    });

    it("keeps the outcome unknown when an ambiguous send left nothing to find yet", async () => {
      const { fetchImpl } = fakeFetch(
        { status: 502, body: {} },
        { status: 422, body: { errors: [{ code: "unprocessable_entity" }] } },
        list(),
        list(),
      );
      const err = await recovering(fetchImpl)
        .createPayout(merchantPayout)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoAmbiguousError);
      expect(settleWouldRefund(err)).toBe(false);
    });

    it("does not look anything up after a clean refusal", async () => {
      const { fetchImpl } = fakeFetch({
        status: 422,
        body: { errors: [{ code: "unprocessable_entity" }] },
      });
      const err = await recovering(fetchImpl)
        .createPayout(merchantPayout)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoRequestError);
      expect(settleWouldRefund(err)).toBe(true);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it("is exported for operators and reconcilers", async () => {
      const { fetchImpl } = fakeFetch(list(listed()));
      const { findTransferByReference } = createPaymongoTransferLookup({
        secretKey: SECRET,
        fetchImpl,
        retries: 0,
      });
      await expect(
        findTransferByReference("TXN-ABCD1234", {
          amount: 15050,
          bic: "BNORPHMMXXX",
          accountNumber: "001234567890",
        }),
      ).resolves.toMatchObject({ payoutRef: "tr_found1" });
    });
  });
});

describe("PayMongo round 3 hardening", () => {
  beforeEach(() => {
    process.env.STELLAR_NETWORK = "testnet";
    delete process.env.STELLAR_NETWORK_PASSPHRASE;
    delete process.env.PAYMONGO_ALLOW_LIVE_ON_TESTNET;
  });

  const expected = { amount: 15050, bic: "BNORPHMMXXX", accountNumber: "001234567890" };
  const lookup = (fetchImpl: ReturnType<typeof fakeFetch>["fetchImpl"]) =>
    createPaymongoTransferLookup({ secretKey: SECRET, fetchImpl, retries: 0 })
      .findTransferByReference;
  const recovering = (fetchImpl: ReturnType<typeof fakeFetch>["fetchImpl"]) =>
    provider(fetchImpl, { recoverByReference: true });
  const retryPayout = { ...merchantPayout, isRetry: true };
  const page = (hasMore: boolean, ...data: unknown[]) => ({
    status: 200,
    body: { has_more: hasMore, data },
  });

  describe("recovered transfers must be for the merchant's account", () => {
    it.each([
      ["the same number", "001234567890"],
      ["the same number with spaces", "0012 3456 7890"],
      ["a masked number ending in the same 4 digits", "****7890"],
      ["a masked number showing more matching digits", "XXXXXX567890"],
    ])("adopts a transfer to %s", async (_l, number) => {
      const { fetchImpl } = fakeFetch(
        list(listed({ destination_account: { number, bic: "BNORPHMMXXX" } })),
      );
      await expect(lookup(fetchImpl)("TXN-ABCD1234", expected)).resolves.toMatchObject({
        payoutRef: "tr_found1",
      });
    });

    it.each([
      ["another unmasked number at the same bank", "001234567891"],
      ["another number ending in the same 4 digits", "555554567890"],
      ["a masked number with other last 4 digits", "****7891"],
      ["a mask with fewer than 4 digits showing", "*******890"],
      ["a bare mask", "************"],
      ["an empty number", ""],
      ["a number that is not a string", 1234567890],
    ])("refuses %s", async (_l, number) => {
      const { fetchImpl } = fakeFetch(
        list(listed({ destination_account: { number, bic: "BNORPHMMXXX" } })),
      );
      const err = await lookup(fetchImpl)("TXN-ABCD1234", expected).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoResponseMismatchError);
      expect((err as Error).message).toContain("destination account");
      expect((err as PaymongoResponseMismatchError).payoutRef).toMatch(/^tr_/);
    });

    it("refuses a transfer with no destination account at all, sending nothing", async () => {
      const { fetchImpl, calls } = fakeFetch(list(listed({ destination_account: undefined })));
      const err = await recovering(fetchImpl)
        .createPayout(retryPayout)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoResponseMismatchError);
      expect(settleWouldRefund(err)).toBe(false);
      expect(calls).toHaveLength(1);
    });
  });

  describe("status reads are checked against the transfer asked for", () => {
    const status = (data: Record<string, unknown>) =>
      provider(fakeFetch({ status: 200, body: { data } }).fetchImpl, { retries: 0 });

    it.each([
      ["data.id", { id: "tr_other", status: "succeeded", amount: 15050, currency: "PHP" }],
      [
        "attributes.id",
        { attributes: { id: "tr_other", status: "succeeded", amount: 15050, currency: "PHP" } },
      ],
      [
        "an outer id that contradicts",
        { id: "tr_other", attributes: { status: "failed", provider_error_code: "x" } },
      ],
    ])("refuses an answer whose %s is another transfer", async (_l, data) => {
      await expect(status(data).getPayoutStatus("tr_abc123")).rejects.toBeInstanceOf(
        PaymongoResponseMismatchError,
      );
    });

    it.each([
      ["its metadata", { metadata: { heypay_reference: "TXN-AAAA2222" } }, "TXN-AAAA2222"],
      ["its reference number", { reference_number: "TXN AAAA2222" }, "TXN-AAAA2222"],
      ["a number of the bank's own", { reference_number: "20261222000123" }, undefined],
    ])("says which payment a transfer names in %s", async (_l, extra, madeFor) => {
      const paid = { id: "tr_1", status: "succeeded", amount: 15050, currency: "PHP" };
      const res = await status({ ...paid, ...extra }).getPayoutStatus("tr_1");
      expect(res.madeFor).toBe(madeFor);
    });

    it("accepts an answer whose ids match the ref", async () => {
      await expect(
        status({
          id: "tr_abc123",
          attributes: { id: "tr_abc123", status: "succeeded", amount: 15050, currency: "php" },
        }).getPayoutStatus("tr_abc123"),
      ).resolves.toMatchObject({ state: "SETTLED" });
    });

    it.each([
      ["missing", undefined],
      ["null", null],
      ["zero", 0],
      ["zero as a string", "0"],
      ["negative", -1],
      ["fractional", 150.5],
    ])("refuses a succeeded transfer whose amount is %s", async (_l, amount) => {
      const err = await status({ id: "tr_1", status: "succeeded", amount, currency: "PHP" })
        .getPayoutStatus("tr_1")
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toMatchObject({ state: "SETTLED" });
    });

    it("names a missing or zero amount as a mismatch for a person", async () => {
      for (const amount of [undefined, null, 0]) {
        await expect(
          status({ id: "tr_1", status: "SUCCEEDED", amount, currency: "PHP" }).getPayoutStatus(
            "tr_1",
          ),
        ).rejects.toBeInstanceOf(PaymongoResponseMismatchError);
      }
    });

    it("refuses a status answer missing a transfer id or missing currency on failed", async () => {
      await expect(
        status({ status: "failed", currency: "PHP" }).getPayoutStatus("tr_1"),
      ).rejects.toBeInstanceOf(PaymongoResponseMismatchError);
      await expect(
        status({ id: "tr_1", status: "failed" }).getPayoutStatus("tr_1"),
      ).rejects.toBeInstanceOf(PaymongoResponseMismatchError);
      await expect(status({ status: "pending" }).getPayoutStatus("tr_1")).rejects.toBeInstanceOf(
        PaymongoResponseMismatchError,
      );
    });

    it.each([
      ["USD", "USD"],
      ["missing", undefined],
    ])("refuses a succeeded transfer whose currency is %s", async (_l, currency) => {
      await expect(
        status({ id: "tr_1", status: "succeeded", amount: 15050, currency }).getPayoutStatus(
          "tr_1",
        ),
      ).rejects.toBeInstanceOf(PaymongoResponseMismatchError);
    });

    it("refuses a pending or failed transfer in another currency too", async () => {
      for (const s of ["pending", "failed"]) {
        await expect(
          status({ id: "tr_1", status: s, amount: 15050, currency: "USD" }).getPayoutStatus("tr_1"),
        ).rejects.toBeInstanceOf(PaymongoResponseMismatchError);
      }
    });

    it("always reports a verified positive netPhp on SETTLED", async () => {
      const s = await status({
        id: "tr_1",
        status: "succeeded",
        amount: "1",
        fee: "nonsense",
        currency: "PHP",
      }).getPayoutStatus("tr_1");
      expect(s.state).toBe("SETTLED");
      expect(s.netPhp?.toFixed(2)).toBe("0.01");
      expect(s.feePhp).toBeUndefined();
    });
  });

  describe("paged reference lookups", () => {
    const other = (id: string) => listed({ id, metadata: { heypay_reference: "TXN-OTHER" } });

    it("follows has_more with after_id until it finds the transfer", async () => {
      const { fetchImpl, calls } = fakeFetch(
        page(true, other("tr_p1a"), other("tr_p1b")),
        page(false, listed()),
      );
      await expect(lookup(fetchImpl)("TXN-ABCD1234", expected)).resolves.toMatchObject({
        payoutRef: "tr_found1",
      });
      expect(calls.map((c) => c.url)).toEqual([
        "https://api.paymongo.com/v2/transfers?reference_number=TXN+ABCD1234&limit=100",
        "https://api.paymongo.com/v2/transfers?reference_number=TXN+ABCD1234&limit=100&after_id=tr_p1b",
      ]);
    });

    it("counts matches across pages, so a duplicate on a later page still stops", async () => {
      const { fetchImpl } = fakeFetch(
        page(true, listed()),
        page(false, listed({ id: "tr_found2" })),
      );
      await expect(lookup(fetchImpl)("TXN-ABCD1234", expected)).rejects.toBeInstanceOf(
        PaymongoResponseMismatchError,
      );
    });

    it(`is inconclusive when the list is still truncated after ${MAX_LOOKUP_PAGES} pages`, async () => {
      const pages = Array.from({ length: MAX_LOOKUP_PAGES }, (_, i) =>
        page(true, other(`tr_p${i}`)),
      );
      const { fetchImpl, calls } = fakeFetch(...pages);
      await expect(lookup(fetchImpl)("TXN-ABCD1234", expected)).rejects.toBeInstanceOf(
        PaymongoAmbiguousError,
      );
      expect(calls).toHaveLength(MAX_LOOKUP_PAGES);
    });

    it.each([
      ["no transfers", page(true)],
      ["a last transfer without an id", page(true, { reference_number: "x" })],
    ])("is inconclusive when has_more comes with %s to page from", async (_l, first) => {
      const { fetchImpl, calls } = fakeFetch(first);
      await expect(lookup(fetchImpl)("TXN-ABCD1234", expected)).rejects.toBeInstanceOf(
        PaymongoAmbiguousError,
      );
      expect(calls).toHaveLength(1);
    });

    it("never POSTs a retry after a truncated lookup", async () => {
      const pages = Array.from({ length: MAX_LOOKUP_PAGES }, (_, i) =>
        page(true, other(`tr_p${i}`)),
      );
      const { fetchImpl, calls } = fakeFetch(...pages);
      const err = await recovering(fetchImpl)
        .createPayout(retryPayout)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoAmbiguousError);
      expect(settleWouldRefund(err)).toBe(false);
      expect(calls.some((c) => c.init.method === "POST")).toBe(false);
    });

    it("keeps an ambiguous send ambiguous when the recovery lookup is truncated", async () => {
      const pages = Array.from({ length: MAX_LOOKUP_PAGES }, (_, i) =>
        page(true, other(`tr_p${i}`)),
      );
      const { fetchImpl } = fakeFetch(
        { status: 502, body: {} },
        { status: 502, body: {} },
        ...pages,
      );
      const err = await recovering(fetchImpl)
        .createPayout(merchantPayout)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoAmbiguousError);
      expect(settleWouldRefund(err)).toBe(false);
    });
  });

  describe("pre-send lookup runs only on a retry", () => {
    it.each([
      ["absent", {}],
      ["false", { isRetry: false }],
    ])("goes straight to the POST when isRetry is %s", async (_l, extra) => {
      const { fetchImpl, calls } = fakeFetch(created());
      await expect(
        recovering(fetchImpl).createPayout({ ...merchantPayout, ...extra }),
      ).resolves.toMatchObject({ payoutRef: "tr_abc123" });
      expect(calls.map((c) => c.init.method ?? "GET")).toEqual(["POST"]);
    });

    it("looks up, verified, before sending a retry", async () => {
      const { fetchImpl, calls } = fakeFetch(list(), list(), created());
      await expect(recovering(fetchImpl).createPayout(retryPayout)).resolves.toMatchObject({
        payoutRef: "tr_abc123",
      });
      expect(calls.map((c) => c.init.method ?? "GET")).toEqual(["GET", "GET", "POST"]);
    });

    it("refuses to POST a retry whose lookup is unreachable", async () => {
      const fetchImpl = vi.fn(async () => {
        throw new TypeError("fetch failed");
      });
      const err = await recovering(fetchImpl)
        .createPayout(retryPayout)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoAmbiguousError);
      expect(settleWouldRefund(err)).toBe(false);
      for (const [, init] of fetchImpl.mock.calls as unknown as Array<[string, RequestInit?]>) {
        expect(init?.method).toBeUndefined();
      }
    });

    it("refuses to POST a retry whose lookup was refused", async () => {
      const { fetchImpl, calls } = fakeFetch({ status: 401, body: { errors: [] } });
      const err = await recovering(fetchImpl)
        .createPayout(retryPayout)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoAmbiguousError);
      expect(settleWouldRefund(err)).toBe(false);
      expect(calls).toHaveLength(1);
    });

    it("never reports a retry's pre-send refusal as safe to refund", async () => {
      const { fetchImpl } = fakeFetch();
      const p = createPaymongoProvider({
        secretKey: SECRET,
        fetchImpl,
        rates,
        retries: 0,
        retryBaseMs: 0,
        sourceAccount: { number: "", name: "" },
      });
      // Off a retry, a missing source account is a clean refusal...
      expect(settleWouldRefund(await p.createPayout(merchantPayout).catch((e: unknown) => e))).toBe(
        true,
      );
      // ...on one, an earlier attempt may have paid before the setting changed.
      const err = await p.createPayout(retryPayout).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoAmbiguousError);
      expect(settleWouldRefund(err)).toBe(false);
      expect(fetchImpl).not.toHaveBeenCalled();
    });
  });

  describe("failure codes are redacted", () => {
    const basic = Buffer.from(`${SECRET}:`).toString("base64");
    const failed = (data: Record<string, unknown>) =>
      provider(
        fakeFetch({
          status: 200,
          body: { data: { id: "tr_1", status: "failed", currency: "PHP", ...data } },
        }).fetchImpl,
        { retries: 0 },
      ).getPayoutStatus("tr_1");

    it.each([
      ["a holder name in provider_error", { provider_error: "Juan Dela Cruz account closed" }],
      ["Basic credentials in provider_error", { provider_error: `Basic ${basic}` }],
      ["a holder name as the code", { provider_error_code: "Juan Dela Cruz" }],
      ["Basic credentials as the code", { provider_error_code: `Basic ${basic}` }],
      ["a key in failure_code", { failure_code: `bad_key_${SECRET}` }],
      ["a bare key in failure_code", { failure_code: "sk_live_Leaked123" }],
      ["an account number in the code", { provider_error_code: "acct_001234567890" }],
    ])("never stores %s", async (_l, data) => {
      const { failureCode } = await failed(data);
      expect(failureCode).toBeDefined();
      for (const leak of [
        "Juan",
        "Dela Cruz",
        "Basic",
        basic,
        SECRET,
        "sk_live_Leaked123",
        "001234567890",
      ]) {
        expect(failureCode).not.toContain(leak);
      }
      expect(failureCode!.length).toBeLessThanOrEqual(100);
      expect(failureCode).toMatch(/^[A-Za-z0-9][A-Za-z0-9_.:*-]*$/);
    });

    it("keeps a plain code, and falls back past an unsafe one", async () => {
      await expect(failed({ provider_error_code: "account_not_found" })).resolves.toMatchObject({
        failureCode: "account_not_found",
      });
      await expect(
        failed({ provider_error_code: "Juan Dela Cruz", failure_code: "invalid_account" }),
      ).resolves.toMatchObject({ failureCode: "invalid_account" });
      await expect(
        failed({ provider_error: "free text only", provider_error_code: null }),
      ).resolves.toMatchObject({ failureCode: "failed" });
    });

    it("caps an over-long code", async () => {
      const { failureCode } = await failed({ provider_error_code: "x".repeat(500) });
      expect(failureCode).toBe("failed");
    });
  });

  describe("toCentavos", () => {
    const tiny = "1.00000000000000000000000000000000000000001";
    it("refuses a fraction of a centavo past Decimal's precision", () => {
      expect(new Decimal(tiny).decimalPlaces()).toBe(41);
      expect(() => toCentavos(new Decimal(tiny))).toThrow(PaymongoPreSendError);
      expect(() => toCentavos(tiny as unknown as Decimal)).toThrow(/fraction of a centavo/);
      expect(() => toCentavos(new Decimal("150.505"))).toThrow(PaymongoPreSendError);
    });
    it("still takes trailing zeros", () => {
      expect(toCentavos(new Decimal("150.5000000000000000000000000000000000000000"))).toBe(15050);
    });
    it("never sends a payout for such an amount", async () => {
      const { fetchImpl } = fakeFetch();
      const err = await provider(fetchImpl)
        .createPayout({ ...merchantPayout, phpAmount: new Decimal(tiny) })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PaymongoPreSendError);
      expect(fetchImpl).not.toHaveBeenCalled();
    });
  });
});
