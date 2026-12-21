import { describe, it, expect, vi } from "vitest";
import { Decimal } from "@/lib/money";
import { createPaymongoQrRail, PaymongoRequestError } from "@/server/rails/paymongo";

type Call = { url: string; init: RequestInit };

function fakeFetch(...responses: Array<{ status: number; body: unknown }>) {
  const calls: Call[] = [];
  const queue = [...responses];
  const fetchImpl = vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    const next = queue.shift();
    if (!next) throw new Error("unexpected fetch");
    return new Response(JSON.stringify(next.body), { status: next.status });
  });
  return { fetchImpl, calls };
}

const rail = (fetchImpl: ReturnType<typeof fakeFetch>["fetchImpl"]) =>
  createPaymongoQrRail({ secretKey: "sk_test_abc", fetchImpl, retries: 1 });

const payout = { ref: "TXN-ABCD1234", phpAmount: new Decimal("150.50"), qrString: "000201QR" };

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

  it("treats an accepted transfer as still pending", async () => {
    const { fetchImpl } = fakeFetch({ status: 200, body: { data: { status: "pending" } } });
    await expect(rail(fetchImpl).getPayoutStatus("tr_1")).resolves.toMatchObject({
      state: "PENDING",
    });
  });

  it("reports a succeeded transfer with the amount and fee in pesos", async () => {
    const { fetchImpl, calls } = fakeFetch({
      status: 200,
      body: { data: { id: "tr_1", status: "succeeded", amount: 15050, fee: 1000 } },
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
      body: { data: { id: "tr_1", attributes: { status: "succeeded", amount: 100 } } },
    });
    await expect(rail(fetchImpl).getPayoutStatus("tr_1")).resolves.toMatchObject({
      state: "SETTLED",
    });
  });

  it("reports a failed transfer with PayMongo's reason", async () => {
    const { fetchImpl } = fakeFetch({
      status: 200,
      body: { data: { status: "failed", provider_error_code: "account_not_found" } },
    });
    await expect(rail(fetchImpl).getPayoutStatus("tr_1")).resolves.toMatchObject({
      state: "FAILED",
      failureCode: "account_not_found",
    });
  });

  it("answers a cancel with the transfer's own status", async () => {
    const { fetchImpl, calls } = fakeFetch({ status: 200, body: { data: { status: "pending" } } });
    await expect(rail(fetchImpl).cancelPayout("tr_1")).resolves.toMatchObject({
      state: "PENDING",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.method).toBeUndefined();
  });
});
