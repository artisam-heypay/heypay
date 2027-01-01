// A payer scans a QR Ph code no HeyPay shop owns: what the decode and quote routes
// answer, and what they leave in the database. The codes are read for real.
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeMerchant, makePayer, resetDb } from "../helpers/db";
import { personalQr, PERSONAL_CODES, storeQr, tlv } from "../helpers/qrph";
import { db } from "@/server/db";
import { dec, type Decimal } from "@/lib/money";
import { encodeCheckoutQr } from "@/server/qrph/encode";
import type { MerchantStatus } from "@/generated/prisma/client";

const user = vi.hoisted(() => ({ id: "", username: "ana", role: "PAYER", isActive: true }));
vi.mock("@/server/auth/sessions", () => ({
  requireRole: async () => user,
  requireUser: async () => user,
}));
vi.mock("@/server/auth/rate-limit", () => ({ rateLimit: async () => {} }));
vi.mock("@/server/stellar/wallet", () => ({
  walletService: {
    canReceive: async () => true,
    holdsOtherIssuer: async () => false,
    lockedXlm: async () => dec("0"),
  },
}));
const getQuote = vi.hoisted(() => vi.fn());
vi.mock("@/server/rails", () => ({
  rail: {
    supportsAsset: () => true,
    getDepositAddress: async () => ({ address: "GRAIL", memo: null }),
    getQuote,
  },
}));
vi.mock("@/server/queue/queues", () => ({ enqueueSettle: async () => {} }));
vi.mock("@/components/payer/ConfirmPayment", () => ({ ConfirmPayment: () => null }));

import ConfirmPaymentPage from "@/app/(payer)/payer/pay/[paymentId]/confirm/page";
import { GET as readPayment } from "@/app/api/payments/[id]/route";
import { POST as confirmRoute } from "@/app/api/payments/[id]/confirm/route";
import { POST as quoteRoute } from "@/app/api/payments/quote/route";
import { POST as decodeRoute } from "@/app/api/qrph/decode/route";
import { listAdminPayments } from "@/server/admin/payments";
import { getPayerPayments, getRecentPayments } from "@/server/payer/data";

type Handler = typeof quoteRoute;
async function post(handler: Handler, body: unknown, id = "") {
  const res = await handler(
    new NextRequest("http://localhost/api/x", {
      method: "POST",
      headers: {
        origin: "http://localhost",
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );
  return { status: res.status, body: await res.json() };
}
const decode = (raw: string) => post(decodeRoute, { raw });
const quote = (body: Record<string, unknown>) => post(quoteRoute, { chooseAsset: true, ...body });

const { gcash, maya } = PERSONAL_CODES;
const CODE = personalQr(gcash);

/** Nothing was priced and nothing was written. */
async function expectNothingStarted() {
  expect(await db.payment.count()).toBe(0);
  expect(await db.exchangeRateSnapshot.count()).toBe(0);
  expect(getQuote).not.toHaveBeenCalled();
}

async function shopWith(
  code: { qrphRaw?: string; qrphMerchantId?: string },
  status?: MerchantStatus,
) {
  const { merchant } = await makeMerchant({ status });
  return db.merchant.update({ where: { id: merchant.id }, data: code });
}

beforeEach(async () => {
  await resetDb();
  vi.stubEnv("QR_PAYOUT_RAIL", "mock");
  user.id = (await makePayer({ cachedXlm: "1000.0000000" })).user.id;
  getQuote.mockReset().mockImplementation(async ({ phpAmount }: { phpAmount: Decimal }) => ({
    asset: "XLM",
    rate: dec("12"),
    phpAmount,
    assetAmount: phpAmount.div(12),
    expiresAt: new Date(Date.now() + 90_000),
    source: "TEST",
  }));
});
afterEach(() => vi.unstubAllEnvs());

describe("a personal code no shop owns", () => {
  it.each(Object.entries(PERSONAL_CODES))("%s: is offered and quoted", async (_, owner) => {
    const raw = personalQr(owner);
    const read = await decode(raw);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({
      merchant: null,
      recipient: { name: owner.name, city: owner.city, amountPhp: null },
    });

    const quoted = await quote({ qrRaw: raw, amountPhp: "100" });
    expect(quoted.status).toBe(200);
    const payment = await db.payment.findUniqueOrThrow({ where: { id: quoted.body.paymentId } });
    expect(payment).toMatchObject({
      merchantId: null,
      qrphRaw: raw,
      payeeName: owner.name,
      payeeCity: owner.city,
      status: "QUOTED",
    });
  });

  it("names the payee, with the warning, on the confirm page and everywhere after", async () => {
    const { body } = await quote({ qrRaw: CODE, amountPhp: "100" });
    const id = body.paymentId as string;
    const html = renderToStaticMarkup(
      await ConfirmPaymentPage({ params: Promise.resolve({ paymentId: id }) }),
    );
    const account = `GCash account ending in ${gcash.account.slice(-4)}`;
    for (const text of [gcash.name, gcash.city, account, "HeyPay has not verified this payee"]) {
      expect(html).toContain(text);
    }

    await db.payment.update({ where: { id }, data: { status: "SETTLED" } });
    const receipt = await readPayment(new NextRequest(`http://localhost/api/payments/${id}`), {
      params: Promise.resolve({ id }),
    });
    expect((await receipt.json()).payment.merchantName).toBe(gcash.name);
    const [recent] = await getRecentPayments(user.id);
    const [listed] = (await getPayerPayments(user.id, { limit: 5 })).items;
    // An admin can also find it by the name on the code.
    const [admin] = (await listAdminPayments({ limit: 5, q: "an** t" })).items;
    for (const row of [recent, listed]) {
      expect(row).toMatchObject({ merchantName: gcash.name, merchantCity: gcash.city });
    }
    expect(admin).toMatchObject({ id, merchantName: gcash.name });
  });

  it("shows no such warning for a shop", async () => {
    const shop = await shopWith({ qrphRaw: CODE });
    const { body } = await quote({ merchantId: shop.id, amountPhp: "100" });
    const html = renderToStaticMarkup(
      await ConfirmPaymentPage({ params: Promise.resolve({ paymentId: body.paymentId }) }),
    );
    expect(html).not.toContain("has not verified");
  });

  it("drops invisible characters from the name it shows", async () => {
    // Written right to left, this name would read as another one.
    const { body } = await decode(personalQr({ ...gcash, name: "ANA\u202E TESTER\n" }));
    expect(body.recipient.name).toBe("ANA TESTER");
  });

  it("sends PayMongo a checksum printed in lowercase the way the standard writes it", async () => {
    const lower = CODE.slice(0, -4) + CODE.slice(-4).toLowerCase();
    expect(lower).not.toBe(CODE);
    const { body } = await quote({ qrRaw: `${lower}\n`, amountPhp: "100" });
    const payment = await db.payment.findUniqueOrThrow({ where: { id: body.paymentId } });
    expect(payment.qrphRaw).toBe(CODE);
  });
});

describe("a code that cannot be paid", () => {
  const REFUSED: [string, string, RegExp][] = [
    ["is damaged", `${CODE.slice(0, -4)}0000`, /damaged/],
    ["has a NUL character in it", personalQr({ ...gcash, name: "AN\0A" }), /damaged/],
    ["is not a QR Ph code", "https://example.com", /not a QR Ph code/],
    ["is not in pesos", personalQr(gcash, { "53": "840" }), /not in Philippine pesos/],
    ["names nobody", personalQr(gcash, { "59": "" }), /does not say who it pays/],
    ["names only invisible characters", personalQr({ ...gcash, name: "\u200B" }), /who it pays/],
    ["names only a blank letter", personalQr({ ...gcash, name: "\u3164" }), /who it pays/],
    ["names only a blank symbol", personalQr({ ...gcash, name: "\u2800" }), /who it pays/],
    ["has a blank account", personalQr({ ...gcash, account: "   " }), /which account it pays/],
    [
      "has a space in the account",
      personalQr({ ...gcash, account: `${gcash.account} ` }),
      /which account it pays/,
    ],
    ["names no country", personalQr(gcash, { "58": "" }), /missing something/],
    ["is of another format", personalQr(gcash, { "00": "02" }), /missing something/],
    ["has an unknown kind of use", personalQr(gcash, { "01": "13" }), /missing something/],
    [
      "gives no account",
      personalQr(gcash, { "27": tlv("00", "com.p2pqrpay") + tlv("01", gcash.bic) }),
      /which account it pays/,
    ],
    [
      "gives no bank",
      personalQr(gcash, { "27": tlv("00", "com.p2pqrpay") + tlv("04", gcash.account) }),
      /which account it pays/,
    ],
    ["asks for nothing", personalQr(gcash, { "01": "12", "54": "0.00" }), /cannot be paid/],
    ["asks for no real amount", personalQr(gcash, { "01": "12", "54": "1e2" }), /cannot be paid/],
  ];

  it.each(REFUSED)("%s: is refused at the scan and at the quote", async (_, raw, message) => {
    const read = await decode(raw);
    expect(read).toMatchObject({
      status: 400,
      body: { error: { message: expect.stringMatching(message) } },
    });
    const quoted = await quote({ qrRaw: raw, amountPhp: "100" });
    expect(quoted).toMatchObject({
      status: 400,
      body: { error: { message: expect.stringMatching(message) } },
    });
    await expectNothingStarted();
  });
});

describe("what the browser may decide", () => {
  it("cannot name another payee than the code does", async () => {
    const shop = await shopWith({ qrphRaw: "OTHER", qrphMerchantId: "OTHER" });
    const both = await quote({ qrRaw: CODE, merchantId: shop.id, amountPhp: "100" });
    expect(both.status).toBe(400);
    await expectNothingStarted();

    const { body } = await quote({
      qrRaw: CODE,
      amountPhp: "100",
      payeeName: "SOMEONE ELSE",
      payeeCity: "ELSEWHERE",
      decoded: { merchantName: "SOMEONE ELSE", account: maya.account },
    });
    const payment = await db.payment.findUniqueOrThrow({ where: { id: body.paymentId } });
    expect(payment).toMatchObject({ qrphRaw: CODE, payeeName: gcash.name, payeeCity: gcash.city });
  });

  it("cannot alter the code itself: its checksum no longer fits", async () => {
    const swapped = CODE.replace(gcash.account, "C".repeat(gcash.account.length));
    expect((await quote({ qrRaw: swapped, amountPhp: "100" })).status).toBe(400);
    await expectNothingStarted();
  });

  it("cannot change the amount a code asks for", async () => {
    const raw = personalQr(maya, { "01": "12", "54": "120.5" });
    expect((await decode(raw)).body.recipient.amountPhp).toBe("120.50");

    for (const amountPhp of ["120.49", "120.51", "12.05"]) {
      const other = await quote({ qrRaw: raw, amountPhp });
      expect(other.status).toBe(400);
      expect(other.body.error.message).toBe("This QR Ph code is for ₱120.50 and no other amount.");
    }
    await expectNothingStarted();
    expect((await quote({ qrRaw: raw, amountPhp: "120.50" })).status).toBe(200);
  });
});

describe("how much one payment can be", () => {
  it.each([
    ["the pilot's limit when it is lower", "300", "250", "250"],
    ["its own cap when the pilot's is higher", "200", "250", "200"],
    ["its own cap when there is no pilot limit", "200", "", "200"],
  ])("at most %s", async (_, cap, pilot, most) => {
    vi.stubEnv("UNREGISTERED_QR_MAX_PHP", cap);
    vi.stubEnv("PILOT_MAX_PAYMENT_PHP", pilot);
    expect((await decode(CODE)).body.recipient.maxPhp).toBe(`${most}.00`);
    const over = await quote({ qrRaw: CODE, amountPhp: `${most}.01` });
    expect(over.status).toBe(400);
    expect(over.body.error.message).toContain(`up to ₱${most}.00`);
    await expectNothingStarted();
    expect((await quote({ qrRaw: CODE, amountPhp: most })).status).toBe(200);
  });

  it("reads a cap that was pasted with quotes around it", async () => {
    vi.stubEnv("UNREGISTERED_QR_MAX_PHP", '"200"');
    expect((await decode(CODE)).body.recipient.maxPhp).toBe("200.00");
  });

  it("at least 10 pesos, the least PayMongo is known to pay such a code", async () => {
    const under = await quote({ qrRaw: CODE, amountPhp: "9.99" });
    expect(under.status).toBe(400);
    expect(under.body.error.message).toContain("at least ₱10.00");
    await expectNothingStarted();
    expect((await quote({ qrRaw: CODE, amountPhp: "10" })).status).toBe(200);
  });
});

describe("a store's code", () => {
  it("stays not registered while no shop owns it", async () => {
    const read = await decode(storeQr());
    expect(read).toMatchObject({ status: 200, body: { merchant: null, recipient: null } });
    expect((await quote({ qrRaw: storeQr(), amountPhp: "100" })).status).toBe(404);
    await expectNothingStarted();
  });
});

describe("a code a HeyPay shop linked", () => {
  // The same account, printed again: the shop is found by its account.
  const REPRINTED = personalQr({ ...gcash, city: "QUEZON CITY" });

  it.each([
    ["the exact code", CODE],
    ["another print of it", REPRINTED],
  ])("%s pays the shop, also when it is a personal one", async (_, raw) => {
    const shop = await shopWith({
      qrphRaw: CODE,
      qrphMerchantId: `${gcash.bic}:${gcash.account}`,
    });
    const read = await decode(raw);
    expect(read.body).toMatchObject({ merchant: { id: shop.id }, recipient: null });
    const { body } = await quote({ qrRaw: raw, amountPhp: "100" });
    const payment = await db.payment.findUniqueOrThrow({ where: { id: body.paymentId } });
    expect(payment).toMatchObject({ merchantId: shop.id, qrphRaw: null, payeeName: null });
  });

  it.each(["SUSPENDED", "PENDING_REVIEW", "DRAFT"] as const)(
    "is not paid around a shop that is %s",
    async (status) => {
      await shopWith({ qrphRaw: "OLD", qrphMerchantId: `${gcash.bic}:${gcash.account}` }, status);
      expect((await decode(CODE)).body).toMatchObject({ merchant: null, recipient: null });
      expect((await quote({ qrRaw: CODE, amountPhp: "100" })).status).toBe(404);
      await expectNothingStarted();
    },
  );

  it.each([
    ["its bank code without XXX", { bic: gcash.bic.slice(0, 8) }],
    ["its account in lowercase", { account: gcash.account.toLowerCase() }],
  ])("is not paid around the shop with %s", async (_, change) => {
    await shopWith(
      { qrphRaw: "OLD", qrphMerchantId: `${gcash.bic}:${gcash.account}` },
      "SUSPENDED",
    );
    const raw = personalQr({ ...gcash, ...change });
    expect((await decode(raw)).body).toMatchObject({ merchant: null, recipient: null });
    expect((await quote({ qrRaw: raw, amountPhp: "100" })).status).toBe(404);
    await expectNothingStarted();
  });
});

describe("a code HeyPay made for a store's order", () => {
  it("leads to the order, and is not paid as an ordinary payment", async () => {
    const shop = await shopWith({ qrphRaw: CODE });
    const id = `chk_${"a1".repeat(10)}`;
    const qrPayload = encodeCheckoutQr(CODE, { id, amountPhp: dec("100") });
    await db.checkout.create({
      data: {
        id,
        merchantId: shop.id,
        mode: "LIVE",
        orderRef: "1042",
        amountPhp: "100.00",
        qrPayload,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const lower = qrPayload.slice(0, -4) + qrPayload.slice(-4).toLowerCase();
    expect(lower).not.toBe(qrPayload);
    for (const raw of [qrPayload, lower]) {
      expect((await decode(raw)).body.checkoutId).toBe(id);
      const quoted = await quote({ qrRaw: raw, amountPhp: "100" });
      expect(quoted).toMatchObject({
        status: 400,
        body: { error: { message: expect.stringContaining("order at a store") } },
      });
    }
    await expectNothingStarted();
  });
});

describe("with QR_PAYOUT_RAIL not set", () => {
  it("answers as before: not registered, and no payment", async () => {
    vi.stubEnv("QR_PAYOUT_RAIL", "");
    // Also a code that would be refused for a missing name were the feature on.
    for (const raw of [CODE, personalQr(gcash, { "59": "" })]) {
      expect(await decode(raw)).toMatchObject({
        status: 200,
        body: { merchant: null, recipient: null },
      });
    }
    expect((await quote({ qrRaw: CODE, amountPhp: "100" })).status).toBe(404);
    await expectNothingStarted();
  });

  it("takes no crypto for a payment quoted before it was turned off", async () => {
    const { body } = await quote({ qrRaw: CODE, amountPhp: "100" });
    vi.stubEnv("QR_PAYOUT_RAIL", "");
    const refused = await post(confirmRoute, {}, body.paymentId);
    expect(refused.status).toBe(409);
    const read = () => db.payment.findUniqueOrThrow({ where: { id: body.paymentId } });
    expect((await read()).status).toBe("QUOTED");

    vi.stubEnv("QR_PAYOUT_RAIL", "mock");
    expect((await post(confirmRoute, {}, body.paymentId)).status).toBe(200);
    expect((await read()).status).toBe("AUTHORIZED");
  });
});
