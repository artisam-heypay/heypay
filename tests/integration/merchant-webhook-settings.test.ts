// The routes behind Settings → Webhooks, with a real database, queue and shop server.
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MerchantStatus, WebhookDeliveryStatus } from "@/generated/prisma/client";
import { decryptSecret } from "@/server/crypto/envelope";
import { db } from "@/server/db";
import { newPaymentReference } from "@/server/payments/reference";
import { makeMerchant, makePayer, resetDb } from "../helpers/db";
import { startShopServer } from "../helpers/shop-server";

const { session, redis } = vi.hoisted(() => ({
  session: { user: null as null | { id: string; role: string } },
  redis: { current: null as unknown },
}));
vi.mock("@/server/auth/sessions", async () => {
  const { forbidden, unauthorized } = await import("@/lib/errors");
  return {
    requireRole: vi.fn(async (role: string) => {
      if (!session.user) throw unauthorized();
      if (session.user.role !== role) throw forbidden();
      return session.user;
    }),
  };
});
vi.mock("@/server/redis", async () => {
  const { makeFakeRedis } = await import("../helpers/fake-redis");
  redis.current = makeFakeRedis();
  return { redis: redis.current };
});

import { DELETE, GET, PUT } from "@/app/api/merchant/webhooks/route";
import { GET as getDeliveries } from "@/app/api/merchant/webhooks/deliveries/route";
import { POST as postRetry } from "@/app/api/merchant/webhooks/deliveries/[id]/retry/route";
import { POST as postRotate } from "@/app/api/merchant/webhooks/secret/rotate/route";
import { POST as postTest } from "@/app/api/merchant/webhooks/test/route";
import { processDeliverWebhookJob } from "@/server/queue/jobs/deliver-webhook";
import { merchantWebhooksQueue } from "@/server/queue/queues";

type Route = typeof GET;
async function call(
  handler: Route,
  method: string,
  opts: { body?: unknown; id?: string; query?: string; site?: string } = {},
) {
  const req = new NextRequest(`http://localhost:3000/api/merchant/webhooks${opts.query ?? ""}`, {
    method,
    headers: { "sec-fetch-site": opts.site ?? "same-origin", "content-type": "application/json" },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  const res = await handler(req, { params: Promise.resolve(opts.id ? { id: opts.id } : {}) } as {
    params: Promise<Record<string, string>>;
  });
  return { status: res.status, body: await res.json() };
}
const save = (url: string) => call(PUT, "PUT", { body: { url } });
const retry = (id: string) => call(postRetry, "POST", { id });

async function signIn(status: MerchantStatus = "ACTIVE") {
  const { user, merchant } = await makeMerchant({ status });
  session.user = { id: user.id, role: "MERCHANT" };
  return merchant;
}
let made = 0;
const delivery = (merchantId: string, status: WebhookDeliveryStatus = "FAILED", data = {}) =>
  db.webhookDelivery.create({
    data: {
      id: `evt_${String(++made).padStart(24, "0")}`,
      merchantId,
      type: "TEST",
      status,
      attemptCount: 6,
      maxAttempts: 6,
      ...data,
    },
  });
const queued = async () =>
  (await merchantWebhooksQueue.getJobs(["waiting"])).map((j) => j.data.deliveryId as string);

const URL_1 = "https://shop.example/heypay?token=hush";
let shop: Awaited<ReturnType<typeof startShopServer>>;
beforeEach(async () => {
  await resetDb();
  await merchantWebhooksQueue.obliterate({ force: true });
  (redis.current as { _reset(): void })._reset();
  session.user = null;
  shop = await startShopServer();
});
afterEach(async () => {
  await shop.stop();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the address and its secret", () => {
  it("makes the secret with the first address and shows it that once", async () => {
    const logs = (["log", "error", "warn", "info"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    await signIn();
    expect((await call(GET, "GET")).body).toEqual({
      endpoint: null,
      deliveries: { items: [], nextCursor: null },
    });

    const first = await save(URL_1);
    expect(first.status).toBe(200);
    const { secret } = first.body;
    expect(secret).toMatch(/^whsec_[0-9a-f]{48}$/);
    const endpoint = { url: URL_1, maskedSecret: `whsec_••••${secret.slice(-4)}` };
    expect(first.body.endpoint).toEqual(endpoint);

    expect((await call(GET, "GET")).body.endpoint).toEqual(endpoint);
    const kept = {
      endpoint: await db.webhookEndpoint.findFirstOrThrow(),
      audit: await db.auditLog.findMany(),
      logs: logs.map((l) => l.mock.calls),
    };
    expect(JSON.stringify(kept)).not.toContain(secret);
    expect(JSON.stringify(kept.audit)).not.toContain("hush");
    expect(kept.audit.map((a) => a.action)).toEqual(["merchant.webhook.save"]);
    expect(decryptSecret(kept.endpoint.secretEnc)).toBe(secret);
  });

  it("keeps the secret when the address changes", async () => {
    await signIn();
    const { secret } = (await save(URL_1)).body;
    const second = (await save("https://shop.example/v2")).body;
    expect(second).toEqual({
      endpoint: {
        url: "https://shop.example/v2",
        maskedSecret: `whsec_••••${secret.slice(-4)}`,
      },
      secret: null,
    });
    expect(decryptSecret((await db.webhookEndpoint.findFirstOrThrow()).secretEnc)).toBe(secret);
  });

  it("gives one secret when the first address is saved twice at once", async () => {
    await signIn();
    const answers = await Promise.all([save(URL_1), save(URL_1)]);
    const secrets = answers.map((a) => a.body.secret).filter(Boolean);
    expect(secrets).toHaveLength(1);
    expect(decryptSecret((await db.webhookEndpoint.findFirstOrThrow()).secretEnc)).toBe(secrets[0]);
  });

  it("replaces the secret: the next event is signed with the new one", async () => {
    vi.stubEnv("WEBHOOK_ALLOW_LOCAL", "true");
    await signIn();
    expect((await call(postRotate, "POST")).status).toBe(404); // no address yet
    const { secret } = (await save(shop.url)).body;
    const { status, body } = await call(postRotate, "POST");
    expect(status).toBe(201);
    expect(body.secret).toMatch(/^whsec_[0-9a-f]{48}$/);
    expect(body.secret).not.toBe(secret);
    expect(JSON.stringify(await db.auditLog.findMany())).not.toContain(body.secret);

    const { id } = (await call(postTest, "POST")).body.delivery;
    await processDeliverWebhookJob({ data: { deliveryId: id } });
    const { headers, raw } = shop.received[0]!;
    const [, t, v1] = /^t=(\d+),v1=(\w+)$/.exec(String(headers["x-heypay-signature"]))!;
    expect(v1).toBe(createHmac("sha256", body.secret).update(`${t}.${raw}`).digest("hex"));
  });

  it.each([
    "http://shop.example/",
    "https://127.0.0.1/",
    "https://[::1]/",
    "https://user:pass@shop.example/",
    "https://shop.example:25/",
    "nonsense",
  ])("refuses %s, saying why", async (url) => {
    await signIn();
    const { status, body } = await save(url);
    expect(status).toBe(400);
    expect(body.error.message).not.toBe("Validation failed.");
    expect(await db.webhookEndpoint.count()).toBe(0);
  });

  it("removes the address", async () => {
    await signIn();
    await save(URL_1);
    expect((await call(DELETE, "DELETE")).status).toBe(200);
    expect((await call(GET, "GET")).body.endpoint).toBeNull();
  });
});

describe("test events", () => {
  it("reaches the shop's server at once and shows in the log", async () => {
    vi.stubEnv("WEBHOOK_ALLOW_LOCAL", "true");
    await signIn();
    await save(shop.url);
    const { status, body } = await call(postTest, "POST");
    expect(status).toBe(201);
    expect(body.delivery).toMatchObject({ type: "webhook.test", status: "PENDING", body: null });
    expect(await queued()).toEqual([body.delivery.id]); // without waiting for the sweep

    await processDeliverWebhookJob({ data: { deliveryId: body.delivery.id } });
    const sent = shop.received[0]!.raw.toString();
    expect(JSON.parse(sent)).toEqual({
      id: body.delivery.id,
      type: "webhook.test",
      createdAt: body.delivery.createdAt,
      mode: "TEST",
      data: { message: expect.any(String) },
    });
    const { items } = (await call(getDeliveries, "GET")).body;
    expect(items).toMatchObject([
      { id: body.delivery.id, status: "DELIVERED", statusCode: 200, attemptCount: 1, body: sent },
    ]);
  });

  it("is over after one failed try, so the merchant gets an answer", async () => {
    vi.stubEnv("WEBHOOK_ALLOW_LOCAL", "true");
    await signIn();
    await save(shop.url);
    shop.status = 500;
    const { id } = (await call(postTest, "POST")).body.delivery;
    await processDeliverWebhookJob({ data: { deliveryId: id } });
    const { items } = (await call(getDeliveries, "GET")).body;
    expect(items).toMatchObject([{ id, status: "FAILED", statusCode: 500, attemptCount: 1 }]);
  });

  it("needs an address, and only a few are sent in a minute", async () => {
    await signIn();
    expect((await call(postTest, "POST")).status).toBe(409);
    await save(URL_1);
    const statuses = [];
    for (let i = 0; i < 11; i++) statuses.push((await call(postTest, "POST")).status);
    expect(statuses).toEqual([...Array(10).fill(201), 429]);
    expect(await db.webhookDelivery.count()).toBe(10);
  });

  it("is still saved, for the sweep to find, when Redis is down", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(merchantWebhooksQueue, "add").mockRejectedValue(new Error("Redis is down"));
    await signIn();
    await save(URL_1);
    expect((await call(postTest, "POST")).status).toBe(201);
    expect(await db.webhookDelivery.count({ where: { status: "PENDING" } })).toBe(1);
  });
});

describe("the log", () => {
  it("lists newest first, a page at a time, with the order each event is about", async () => {
    const merchant = await signIn();
    const { user } = await makePayer();
    const payment = (checkoutId?: string) =>
      db.payment.create({
        data: {
          reference: newPaymentReference(),
          payerId: user.id,
          merchantId: merchant.id,
          checkoutId,
          amountPhp: "120.00",
          quotedRate: "12.00000000",
          amountAsset: "10.0000000",
        },
      });
    const { id: checkoutId } = await db.checkout.create({
      data: {
        id: "chk_1",
        merchantId: merchant.id,
        mode: "LIVE",
        orderRef: "order-12",
        amountPhp: "120.00",
        qrPayload: "QR",
        expiresAt: new Date(),
      },
    });
    const at = (s: number) => ({ createdAt: new Date(Date.UTC(2026, 11, 29, 9, 0, s)) });
    const [ordered, scanned] = [await payment(checkoutId), await payment()];
    const paid = { type: "PAYMENT_PAID" } as const;
    await delivery(merchant.id, "DELIVERED", { ...paid, ...at(1), paymentId: ordered.id });
    await delivery(merchant.id, "DELIVERED", { ...paid, ...at(2), paymentId: scanned.id });
    await delivery(merchant.id, "FAILED", at(3));

    const first = (await call(getDeliveries, "GET", { query: "?limit=2" })).body;
    expect(first.items.map((d: { about: string }) => d.about)).toEqual([
      null,
      `Payment ${scanned.reference}`,
    ]);
    const second = (
      await call(getDeliveries, "GET", { query: `?limit=2&cursor=${first.nextCursor}` })
    ).body;
    expect(second.items).toMatchObject([{ type: "payment.paid", about: "Order order-12" }]);
    expect(second.nextCursor).toBeNull();
  });

  it("tries a failed event once more, and one more failure ends it again", async () => {
    vi.stubEnv("WEBHOOK_ALLOW_LOCAL", "true");
    const merchant = await signIn();
    await save(shop.url);
    // Given up on early, for example while the address was removed.
    const { id } = await delivery(merchant.id, "FAILED", { attemptCount: 1 });
    shop.status = 500;
    const { status, body } = await retry(id);
    expect(status).toBe(200);
    expect(body.delivery).toMatchObject({ id, status: "PENDING" });
    expect(await queued()).toEqual([id]);
    await processDeliverWebhookJob({ data: { deliveryId: id } });
    expect(await db.webhookDelivery.findFirstOrThrow()).toMatchObject({
      status: "FAILED",
      attemptCount: 2,
    });

    shop.status = 200;
    await retry(id);
    await processDeliverWebhookJob({ data: { deliveryId: id } });
    expect(await db.webhookDelivery.findFirstOrThrow()).toMatchObject({
      status: "DELIVERED",
      attemptCount: 3,
    });
    expect(shop.received).toHaveLength(2);
  });

  it("does not send again what is delivered, waiting or already asked for", async () => {
    const merchant = await signIn();
    await save(URL_1);
    for (const status of ["DELIVERED", "PENDING"] as const) {
      expect((await retry((await delivery(merchant.id, status)).id)).status).toBe(409);
    }
    const { id } = await delivery(merchant.id);
    const answers = await Promise.all([retry(id), retry(id)]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
  });
});

describe("who may do what", () => {
  const changes: [string, () => ReturnType<typeof call>][] = [
    ["save", () => save(URL_1)],
    ["rotate", () => call(postRotate, "POST")],
    ["test", () => call(postTest, "POST")],
    ["retry", () => retry("evt_1")],
    ["remove", () => call(DELETE, "DELETE")],
  ];
  const reads: typeof changes = [
    ["settings", () => call(GET, "GET")],
    ["deliveries", () => call(getDeliveries, "GET")],
  ];

  it.each([...changes, ...reads])("%s needs a signed-in merchant", async (_name, act) => {
    expect((await act()).status).toBe(401);
    session.user = { id: "payer", role: "PAYER" };
    expect((await act()).status).toBe(403);
  });

  it.each([
    ["save", PUT],
    ["rotate", postRotate],
    ["test", postTest],
    ["retry", postRetry],
    ["remove", DELETE],
  ] as const)("%s refuses a request from another site", async (_name, handler) => {
    await signIn();
    const opts = { body: { url: URL_1 }, id: "evt_1", site: "cross-site" };
    expect((await call(handler, "POST", opts)).status).toBe(403);
  });

  it("a suspended merchant can look and remove, nothing else", async () => {
    await signIn("SUSPENDED");
    const statuses = [];
    for (const [, act] of [...changes, ...reads]) statuses.push((await act()).status);
    expect(statuses).toEqual([403, 403, 403, 403, 200, 200, 200]);
  });

  it("another merchant's webhook can be neither seen nor touched", async () => {
    const theirs = await signIn();
    await save(URL_1);
    const { id } = await delivery(theirs.id);
    const before = await db.webhookEndpoint.findFirstOrThrow();

    await signIn();
    expect((await call(GET, "GET")).body).toEqual({
      endpoint: null,
      deliveries: { items: [], nextCursor: null },
    });
    expect((await call(getDeliveries, "GET")).body.items).toEqual([]);
    expect((await call(getDeliveries, "GET", { query: `?cursor=${id}` })).body.items).toEqual([]);
    expect((await call(postRotate, "POST")).status).toBe(404);
    await save("https://mine.example/");
    expect((await retry(id)).status).toBe(404);
    await call(DELETE, "DELETE");
    expect(await db.webhookEndpoint.findMany()).toEqual([before]);
    expect((await db.webhookDelivery.findFirstOrThrow()).status).toBe("FAILED");
  });
});
