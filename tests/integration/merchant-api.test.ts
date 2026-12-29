import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiMode, PaymentStatus } from "@/generated/prisma/client";
import { dec } from "@/lib/money";
import { db } from "@/server/db";
import { crc16ccitt } from "@/server/qrph/crc";
import { invite, makeMerchant, makePayer, resetDb } from "../helpers/db";
import { qrphFixture } from "../helpers/qrph";

type TestUser = { id: string; username: string; role: string; isActive: boolean };
const { session, redis } = vi.hoisted(() => ({
  session: { user: null as null | TestUser },
  redis: { current: null as unknown },
}));
vi.mock("@/server/auth/sessions", () => ({
  requireRole: vi.fn(async () => session.user),
  requireUser: vi.fn(async () => session.user),
}));
vi.mock("@/server/redis", async () => {
  const { makeFakeRedis } = await import("../helpers/fake-redis");
  redis.current = makeFakeRedis();
  return { redis: redis.current };
});
vi.mock("@/server/stellar/wallet", () => ({
  walletService: {
    canReceive: async () => true,
    holdsOtherIssuer: async () => false,
    lockedXlm: async () => dec("0"),
  },
}));
vi.mock("@/server/rails", () => ({
  rail: {
    supportsAsset: () => true,
    minSellAmount: () => null,
    getDepositAddress: async () => ({ address: "GRAIL", memo: null }),
    getQuote: async () => ({
      asset: "XLM",
      rate: dec("12"),
      expiresAt: new Date(Date.now() + 90_000),
    }),
  },
}));
vi.mock("@/server/queue/queues", () => ({ enqueueSettle: vi.fn(async () => {}) }));

import { POST as postCheckout } from "@/app/api/v1/checkouts/route";
import { GET as getCheckout } from "@/app/api/v1/checkouts/[id]/route";
import { GET as listPayments } from "@/app/api/v1/payments/route";
import { GET as getPayment } from "@/app/api/v1/payments/[id]/route";
import { GET as listKeys, POST as postKey } from "@/app/api/merchant/api-keys/route";
import { DELETE as deleteKey } from "@/app/api/merchant/api-keys/[id]/route";
import { POST as postRotate } from "@/app/api/merchant/api-keys/[id]/rotate/route";
import { POST as postQuote } from "@/app/api/payments/quote/route";
import { POST as postConfirm } from "@/app/api/payments/[id]/confirm/route";
import { POST as postDecode } from "@/app/api/qrph/decode/route";
import { createApiKey } from "@/server/merchant/api-keys";
import { checkoutForPayer } from "@/server/merchant/checkouts";

const QRPH = qrphFixture();
const BASE = "http://localhost:3000";

const params = (id?: string) => ({ params: Promise.resolve(id ? { id } : {}) }) as never;
const api = (key: string | null, path: string, body?: unknown, headers = {}) =>
  new NextRequest(`${BASE}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const app = (path: string, method: string, body?: unknown, headers = {}) =>
  new NextRequest(`${BASE}${path}`, {
    method,
    headers: { "sec-fetch-site": "same-origin", "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function shop(status: "ACTIVE" | "PENDING_REVIEW" | "SUSPENDED" = "ACTIVE") {
  const { user, merchant } = await makeMerchant({ status });
  await db.merchant.update({ where: { id: merchant.id }, data: { qrphRaw: QRPH } });
  const key = async (mode: ApiMode) => (await createApiKey(merchant.id, mode)).key;
  return { user, merchant, live: await key("LIVE"), test: await key("TEST") };
}
const order = { amountPhp: "120.00", orderRef: "order-12" };
async function newCheckout(key: string, body: object = order, headers = {}) {
  const res = await postCheckout(api(key, "/api/v1/checkouts", body, headers), params());
  return { status: res.status, body: await res.json() };
}
const readCheckout = async (key: string, id: string) => {
  const res = await getCheckout(api(key, `/api/v1/checkouts/${id}`), params(id));
  return { status: res.status, body: await res.json() };
};
async function signInPayer() {
  const { user } = await makePayer();
  return { id: user.id, username: user.username, role: "PAYER", isActive: true };
}
async function quoteAs(user: TestUser, checkoutId: string) {
  session.user = user;
  const res = await postQuote(app("/api/payments/quote", "POST", { checkoutId }), params());
  return { status: res.status, body: await res.json() };
}
const confirmReq = (paymentId: string) =>
  postConfirm(
    app(`/api/payments/${paymentId}/confirm`, "POST", {}, { "idempotency-key": randomUUID() }),
    params(paymentId),
  );
/** Moves a payment straight to where a settled, failed or refunded one ends up. */
async function endAs(id: string, path: PaymentStatus[], data = {}) {
  for (const toStatus of path) await db.paymentEvent.create({ data: { paymentId: id, toStatus } });
  await db.payment.update({ where: { id }, data: { status: path.at(-1)!, ...data } });
}

beforeEach(async () => {
  await resetDb();
  (redis.current as { _reset(): void })._reset();
  session.user = null;
});
afterEach(() => vi.unstubAllEnvs());

describe("API keys", () => {
  it("shows a key once, stores only its hash, and lists it masked", async () => {
    const { user } = await makeMerchant();
    session.user = { id: user.id, username: user.username, role: "MERCHANT", isActive: true };
    const res = await postKey(app("/api/merchant/api-keys", "POST", { mode: "TEST" }), params());
    expect(res.status).toBe(201);
    const { key } = await res.json();
    expect(key.key).toMatch(/^hp_test_[0-9a-f]{48}$/);
    expect(JSON.stringify(await db.merchantApiKey.findMany())).not.toContain(key.key);

    const listed = await (await listKeys(app("/api/merchant/api-keys", "GET"), params())).json();
    expect(listed.keys).toHaveLength(1);
    expect(listed.keys[0].masked).toBe(`hp_test_••••${key.key.slice(-4)}`);
    expect(JSON.stringify(listed)).not.toContain(key.key);
    expect(await db.auditLog.count({ where: { action: "merchant.api_key.create" } })).toBe(1);
  });

  it("rotates a key: the old one stops working, the new one works", async () => {
    const { user, live } = await shop();
    session.user = { id: user.id, username: user.username, role: "MERCHANT", isActive: true };
    const { id } = await db.merchantApiKey.findFirstOrThrow({ where: { mode: "LIVE" } });
    const res = await postRotate(app(`/x/${id}/rotate`, "POST"), params(id));
    const { key } = await res.json();
    expect(key.mode).toBe("LIVE");
    expect((await newCheckout(live)).status).toBe(401);
    expect((await newCheckout(key.key)).status).toBe(201);
  });

  it("revokes a key, and leaves another merchant's alone", async () => {
    const mine = await shop();
    const other = await shop();
    session.user = { id: mine.user.id, username: "m", role: "MERCHANT", isActive: true };
    const theirs = await db.merchantApiKey.findFirstOrThrow({
      where: { merchantId: other.merchant.id, mode: "LIVE" },
    });
    expect((await deleteKey(app("/x", "DELETE"), params(theirs.id))).status).toBe(404);
    expect((await postRotate(app("/x", "POST"), params(theirs.id))).status).toBe(404);
    expect((await newCheckout(other.live)).status).toBe(201);

    const own = await db.merchantApiKey.findFirstOrThrow({
      where: { merchantId: mine.merchant.id, mode: "LIVE" },
    });
    expect((await deleteKey(app("/x", "DELETE"), params(own.id))).status).toBe(200);
    expect((await newCheckout(mine.live)).status).toBe(401);
  });

  it("refuses a request from another site", async () => {
    const { user } = await makeMerchant();
    session.user = { id: user.id, username: user.username, role: "MERCHANT", isActive: true };
    const req = app("/x", "POST", { mode: "LIVE" }, { "sec-fetch-site": "cross-site" });
    expect((await postKey(req, params())).status).toBe(403);
  });

  it("refuses a missing, malformed or unknown key", async () => {
    for (const key of [null, "nope", `hp_live_${"0".repeat(48)}`]) {
      const res = await postCheckout(api(key, "/api/v1/checkouts", order), params());
      expect(res.status).toBe(401);
      expect((await res.json()).error.code).toBe("UNAUTHORIZED");
    }
  });

  it("limits how often one key can call", async () => {
    const { live } = await shop();
    let last = 200;
    for (let i = 0; i < 125 && last === 200; i++) {
      last = (await listPayments(api(live, "/api/v1/payments"), params())).status;
    }
    expect(last).toBe(429);
  });

  it("stops working when its owner is switched off or not invited to the pilot", async () => {
    const { user, live } = await shop();
    vi.stubEnv("PILOT_INVITE_ONLY", "true");
    await db.user.update({ where: { id: user.id }, data: { email: "shop@example.com" } });
    expect((await newCheckout(live)).status).toBe(403);
    await invite("shop@example.com");
    expect((await newCheckout(live)).status).toBe(201);
    await invite("shop@example.com", { removedAt: new Date() });
    expect((await newCheckout(live)).status).toBe(403);
    vi.unstubAllEnvs();
    await db.user.update({ where: { id: user.id }, data: { isActive: false } });
    expect((await newCheckout(live)).status).toBe(403);
  });
});

describe("POST /v1/checkouts", () => {
  it("returns a pay link and a QR code with the amount filled in", async () => {
    const { live, merchant } = await shop();
    const { status, body } = await newCheckout(live);
    expect(status).toBe(201);
    expect(body).toMatchObject({
      status: "OPEN",
      mode: "LIVE",
      orderRef: "order-12",
      amountPhp: "120.00",
      payUrl: `${BASE}/payer/checkout/${body.id}`,
      paymentId: null,
    });
    expect(body.qrDataUrl).toMatch(/^data:image\/png;base64,/);

    session.user = await signInPayer();
    const res = await postDecode(app("/x", "POST", { raw: body.qrPayload }), params());
    expect(await res.json()).toMatchObject({
      checkoutId: body.id,
      decoded: { amountPhp: "120.00" },
      merchant: { id: merchant.id },
    });
  });

  it("does not follow a checkout id copied into another code", async () => {
    const { live } = await shop();
    const { body } = await newCheckout(live);
    const forged = body.qrPayload.slice(0, -4).replace("5406120.00", "5406999.00");
    session.user = await signInPayer();
    const res = await postDecode(app("/x", "POST", { raw: forged + crc16ccitt(forged) }), params());
    expect((await res.json()).checkoutId).toBeNull();
  });

  it.each([
    [{ orderRef: "a" }],
    [{ amountPhp: "0", orderRef: "a" }],
    [{ amountPhp: "1.234", orderRef: "a" }],
    [{ amountPhp: "-5", orderRef: "a" }],
    [{ amountPhp: "5", orderRef: " " }],
    [{ amountPhp: "5", orderRef: "a", expiresInMinutes: 1 }],
  ])("refuses %j", async (body) => {
    const { live } = await shop();
    expect((await newCheckout(live, body)).status).toBe(400);
  });

  it("refuses an amount over the pilot limit", async () => {
    vi.stubEnv("PILOT_MAX_PAYMENT_PHP", "100");
    const { live } = await shop();
    const { status, body } = await newCheckout(live);
    expect(status).toBe(400);
    expect(body.error.details.reason).toBe("pilot_payment_limit");
  });

  it("makes one checkout for one Idempotency-Key, even when sent twice at once", async () => {
    const { live } = await shop();
    const idem = { "idempotency-key": "k-1" };
    const both = await Promise.all([
      newCheckout(live, order, idem),
      newCheckout(live, order, idem),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(both[0].body.id).toBe(both[1].body.id);
    expect(await db.checkout.count()).toBe(1);
    const changed = await newCheckout(live, { ...order, amountPhp: "121" }, idem);
    expect(changed.status).toBe(409);
  });

  it("needs an approved merchant, but lets one in review build with a test key", async () => {
    const review = await shop("PENDING_REVIEW");
    expect((await newCheckout(review.live)).status).toBe(409);
    expect((await newCheckout(review.test)).status).toBe(201);
    const suspended = await shop("SUSPENDED");
    expect((await newCheckout(suspended.test)).status).toBe(409);
  });

  it("says to link a QR code when the merchant's is not readable", async () => {
    const { live, merchant } = await shop();
    await db.merchant.update({ where: { id: merchant.id }, data: { qrphRaw: "" } });
    expect((await newCheckout(live)).status).toBe(409);
  });
});

describe("GET /v1/checkouts/:id", () => {
  it("hides a checkout from another merchant and from the other mode", async () => {
    const a = await shop();
    const b = await shop();
    const { body } = await newCheckout(a.live);
    expect((await readCheckout(a.live, body.id)).status).toBe(200);
    expect((await readCheckout(b.live, body.id)).status).toBe(404);
    expect((await readCheckout(a.test, body.id)).status).toBe(404);
  });
});

describe("paying a checkout", () => {
  it("goes from open to paid, with the escrow hashes on the checkout and the payment", async () => {
    const { live, merchant } = await shop();
    const { body: c } = await newCheckout(live);
    const q = await quoteAs(await signInPayer(), c.id);
    expect(q.status).toBe(200);
    expect(q.body.amountPhp).toBe("120.00");
    // A price alone is not a payment.
    expect((await readCheckout(live, c.id)).body.status).toBe("OPEN");
    expect((await getPayment(api(live, "/x"), params(q.body.paymentId))).status).toBe(404);

    expect((await confirmReq(q.body.paymentId)).status).toBe(200);
    expect((await readCheckout(live, c.id)).body.status).toBe("PROCESSING");

    await endAs(q.body.paymentId, ["SETTLED"], {
      escrowJobId: "job",
      stellarTxHash: "dep",
      escrowReleaseTxHash: "rel",
      settledAt: new Date(),
    });
    const paid = (await readCheckout(live, c.id)).body;
    expect(paid).toMatchObject({
      status: "PAID",
      paymentId: q.body.paymentId,
      escrow: { deposit: { txHash: "dep" }, release: { txHash: "rel" }, refund: null },
    });
    const p = await (await getPayment(api(live, "/x"), params(q.body.paymentId))).json();
    expect(p).toMatchObject({
      status: "PAID",
      checkoutId: c.id,
      orderRef: "order-12",
      amountPhp: "120.00",
      escrow: paid.escrow,
    });
    expect((await db.payment.findFirstOrThrow()).merchantId).toBe(merchant.id);
    expect((await quoteAs(await signInPayer(), c.id)).status).toBe(409);
  });

  it("charges only one of two payers who confirm the same order at once", async () => {
    const { live } = await shop();
    const { body: c } = await newCheckout(live);
    const [a, b] = [await signInPayer(), await signInPayer()];
    const qa = await quoteAs(a, c.id);
    const qb = await quoteAs(b, c.id);
    const { confirmPayment } = await import("@/server/payments/confirm");
    const results = await Promise.allSettled([
      confirmPayment({ paymentId: qa.body.paymentId, payerId: a.id, idemKey: randomUUID() }),
      confirmPayment({ paymentId: qb.body.paymentId, payerId: b.id, idemKey: randomUUID() }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await db.payment.count({ where: { status: "AUTHORIZED" } })).toBe(1);
    // The payer who was refused has nothing held.
    const held = await db.custodialWallet.findMany({ where: { reservedXlm: { gt: 0 } } });
    expect(held).toHaveLength(1);
  });

  it("refuses to start or confirm a payment once the checkout has expired", async () => {
    const { live } = await shop();
    const { body: c } = await newCheckout(live);
    const q = await quoteAs(await signInPayer(), c.id);
    await db.checkout.update({ where: { id: c.id }, data: { expiresAt: new Date(0) } });
    expect((await confirmReq(q.body.paymentId)).status).toBe(409);
    expect((await quoteAs(await signInPayer(), c.id)).status).toBe(409);
    expect((await readCheckout(live, c.id)).body.status).toBe("EXPIRED");
  });

  it("never reads as expired while a payment confirmed in the last moment is being saved", async () => {
    const { live } = await shop();
    const idempotent = { "idempotency-key": "order-12" };
    const { body: checkout } = await newCheckout(live, order, idempotent);
    const payer = await signInPayer();
    const quote = await quoteAs(payer, checkout.id);
    const wallet = await db.custodialWallet.findUniqueOrThrow({ where: { userId: payer.id } });

    // Another transaction of this payer holds the confirmation up until after the expiry.
    let walletHeld = () => {};
    let letGo = () => {};
    const isHeld = new Promise<void>((resolve) => (walletHeld = resolve));
    const released = new Promise<void>((resolve) => (letGo = resolve));
    const holding = db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "CustodialWallet" WHERE id = ${wallet.id} FOR UPDATE`;
      walletHeld();
      await released;
    });
    await isHeld;
    const expiresAt = new Date(Date.now() + 500);
    await db.checkout.update({ where: { id: checkout.id }, data: { expiresAt } });
    const confirming = confirmReq(quote.body.paymentId);
    await new Promise((resolve) => setTimeout(resolve, 700));

    const reading = readCheckout(live, checkout.id);
    const repeating = newCheckout(live, order, idempotent);
    const page = checkoutForPayer(checkout.id);
    const again = quoteAs(payer, checkout.id);
    await new Promise((resolve) => setTimeout(resolve, 100));
    letGo();
    await holding;
    expect((await confirming).status).toBe(200);
    expect((await reading).body.status).toBe("PROCESSING");
    expect((await repeating).body.status).toBe("PROCESSING");
    expect((await page)?.refusal).toBe("This order is already being paid.");
    expect((await again).body.error.message).toBe("This order is already being paid.");
  });

  it("stays open after a payment that failed before any crypto moved, then ends failed", async () => {
    const { live } = await shop();
    const { body: c } = await newCheckout(live);
    const q = await quoteAs(await signInPayer(), c.id);
    await endAs(q.body.paymentId, ["AUTHORIZED", "FAILED"]);
    expect((await readCheckout(live, c.id)).body.status).toBe("OPEN");
    expect((await quoteAs(await signInPayer(), c.id)).status).toBe(200);
    await db.checkout.update({ where: { id: c.id }, data: { expiresAt: new Date(0) } });
    expect((await readCheckout(live, c.id)).body.status).toBe("FAILED");
  });

  it.each([
    ["REFUNDED", ["AUTHORIZED", "REFUND_PENDING", "REFUNDED"]],
    ["FAILED", ["AUTHORIZED", "REFUND_PENDING", "FAILED"]],
  ] as [string, PaymentStatus[]][])("closes as %s once crypto had moved", async (end, path) => {
    const { live } = await shop();
    const { body: c } = await newCheckout(live);
    const q = await quoteAs(await signInPayer(), c.id);
    await endAs(q.body.paymentId, path);
    expect((await readCheckout(live, c.id)).body.status).toBe(end);
    expect((await quoteAs(await signInPayer(), c.id)).status).toBe(409);
  });

  it("never takes real money for a test checkout", async () => {
    const { test } = await shop();
    const { body: c } = await newCheckout(test);
    const payer = await signInPayer();
    vi.stubEnv("STELLAR_NETWORK", "mainnet");
    vi.stubEnv("STELLAR_NETWORK_PASSPHRASE", "Public Global Stellar Network ; September 2015");
    vi.stubEnv("PILOT_INVITE_ONLY", "false");
    const q = await quoteAs(payer, c.id);
    expect(q.status).toBe(409);
    expect(q.body.error.message).toContain("test order");
  });
});

describe("GET /v1/payments", () => {
  async function paid(merchantId: string, checkoutId: string | null, status: PaymentStatus) {
    const { user } = await makePayer();
    return db.payment.create({
      data: {
        reference: randomUUID(),
        payerId: user.id,
        merchantId,
        checkoutId,
        amountPhp: "50",
        quotedRate: "10",
        amountAsset: "5",
        status,
      },
    });
  }
  const list = async (key: string, query = "") =>
    (await listPayments(api(key, `/api/v1/payments${query}`), params())).json();

  it("lists the calling merchant's payments of its mode, filtered and in pages", async () => {
    const a = await shop();
    const b = await shop();
    const { body: liveOrder } = await newCheckout(a.live);
    const { body: testOrder } = await newCheckout(a.test);
    const counter = await paid(a.merchant.id, null, "SETTLED");
    const online = await paid(a.merchant.id, liveOrder.id, "PAYOUT_SUBMITTED");
    const testPay = await paid(a.merchant.id, testOrder.id, "SETTLED");
    await paid(a.merchant.id, null, "QUOTED");
    await paid(b.merchant.id, null, "SETTLED");

    const ids = (r: { data: { id: string }[] }) => r.data.map((p) => p.id);
    expect(ids(await list(a.live))).toEqual([online.id, counter.id]);
    expect(ids(await list(a.test))).toEqual([testPay.id]);
    expect(ids(await list(a.live, "?status=PROCESSING"))).toEqual([online.id]);
    expect(ids(await list(a.live, "?status=PAID"))).toEqual([counter.id]);
    expect(ids(await list(a.live, "?orderRef=order-12"))).toEqual([online.id]);

    const first = await list(a.live, "?limit=1");
    expect(first.nextCursor).toBe(online.id);
    const second = await list(a.live, `?limit=1&cursor=${first.nextCursor}`);
    expect(ids(second)).toEqual([counter.id]);
    expect(second.nextCursor).toBeNull();

    expect((await getPayment(api(b.live, "/x"), params(counter.id))).status).toBe(404);
    expect((await getPayment(api(a.test, "/x"), params(counter.id))).status).toBe(404);
    const bad = await listPayments(api(a.live, "/api/v1/payments?status=NOPE"), params());
    expect(bad.status).toBe(400);
  });
});
