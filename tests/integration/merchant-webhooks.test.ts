// The events a shop's own server gets: from the settle job, through the database and
// the real queue in Redis, to a real HTTP server. Only the payout rail and the Stellar
// network are stand-ins.
import { createHmac } from "node:crypto";
import { Worker } from "bullmq";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiMode, PaymentStatus } from "@/generated/prisma/client";
import { dec } from "@/lib/money";
import { encryptSecret } from "@/server/crypto/envelope";
import { db } from "@/server/db";
import { newPaymentReference } from "@/server/payments/reference";
import { escrowJobId } from "@/server/stellar/escrow";
import { makeMerchant, makePayer, resetDb } from "../helpers/db";
import { startShopServer, type ReceivedEvent } from "../helpers/shop-server";

const { getPayoutStatus, escrow } = vi.hoisted(() => ({
  getPayoutStatus: vi.fn(),
  escrow: {
    release: vi.fn(),
    refund: vi.fn(),
    getJob: vi.fn(),
    getLatestLedger: vi.fn(async () => 50),
  },
}));
vi.mock("@/server/rails", () => ({ fastSettleEnabled: () => false, rail: { getPayoutStatus } }));
vi.mock("@/server/stellar/escrow", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/stellar/escrow")>()),
  escrowFor: () => escrow,
}));
vi.mock("@/server/stellar/wallet", () => ({
  walletService: { confirmTx: async () => true },
}));

import {
  processDeliverWebhookJob,
  processWebhookSweepJob,
} from "@/server/queue/jobs/deliver-webhook";
import { processSettleJob } from "@/server/queue/jobs/settle";
import {
  bullConnection,
  merchantWebhooksQueue,
  QUEUE_NAMES,
  scheduleWebhookSweep,
  settleQueue,
} from "@/server/queue/queues";
import { removeWebhook, saveWebhookUrl } from "@/server/merchant/webhooks";
import * as payload from "@/server/webhooks/payload";
import { applyTransition } from "@/server/payments/state-machine";

const SECRET = "whsec_" + "5e".repeat(24);
const MINUTE = 60_000;
let shop: Awaited<ReturnType<typeof startShopServer>>;

beforeEach(async () => {
  await resetDb();
  await merchantWebhooksQueue.obliterate({ force: true });
  await settleQueue.obliterate({ force: true });
  shop = await startShopServer();
  getPayoutStatus.mockReset().mockResolvedValue({ state: "SETTLED", netPhp: dec("120") });
  let releases = 0;
  escrow.release
    .mockReset()
    .mockImplementation(async () => ({ txHash: `RELEASEHASH${++releases}` }));
  escrow.refund.mockReset().mockResolvedValue({ txHash: "REFUNDHASH" });
  escrow.getJob.mockReset().mockResolvedValue({
    from: "GPAYER",
    amount: dec("10"),
    deadlineLedger: 100,
    status: "Held",
  });
  vi.stubEnv("WEBHOOK_ALLOW_LOCAL", "true");
  vi.stubEnv("ESCROW_ENABLED", "true");
  vi.stubEnv("HEYPAY_TREASURY_SECRET_ENC", encryptSecret("STREASURY"));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  await shop.stop();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function makeShop(opts: { listening?: boolean; url?: string } = {}) {
  const { merchant } = await makeMerchant();
  if (opts.listening !== false) {
    await db.webhookEndpoint.create({
      data: {
        merchantId: merchant.id,
        url: opts.url ?? shop.url,
        secretEnc: encryptSecret(SECRET),
        secretLast4: SECRET.slice(-4),
      },
    });
  }
  return merchant;
}

/** A payment to the shop, by default one whose payout the bank has accepted. */
async function pay(
  merchantId: string | null,
  opts: { status?: PaymentStatus; order?: ApiMode } = {},
) {
  const { user } = await makePayer();
  const reference = newPaymentReference();
  const checkout =
    opts.order &&
    (await db.checkout.create({
      data: {
        id: `chk_${reference}`,
        merchantId: merchantId!,
        mode: opts.order,
        orderRef: "order-12",
        amountPhp: "120.00",
        qrPayload: "QR",
        expiresAt: new Date(Date.now() + 60 * MINUTE),
      },
    }));
  const payment = await db.payment.create({
    data: {
      reference,
      payerId: user.id,
      merchantId,
      checkoutId: checkout?.id,
      amountPhp: "120.00",
      quotedRate: "12.00000000",
      amountAsset: "10.0000000",
      status: opts.status ?? "PAYOUT_SUBMITTED",
      stellarTxHash: `DEPOSIT-${reference}`,
      payoutRef: `tr_${reference}`,
      payoutRequestedAt: new Date(),
    },
  });
  return db.payment.update({
    where: { id: payment.id },
    data: { escrowJobId: escrowJobId(payment.id).toString("hex") },
  });
}

const settle = (paymentId: string) => processSettleJob({ data: { paymentId } });
const deliver = (deliveryId: string) => processDeliverWebhookJob({ data: { deliveryId } });
const only = () => db.webhookDelivery.findFirstOrThrow({ include: { attempts: true } });
/** Lets the wait before the next attempt go by. */
const wait = (id: string) =>
  db.webhookDelivery.update({ where: { id }, data: { nextAttemptAt: new Date(Date.now() - 1) } });
/** One event waiting to be sent to a shop. */
async function event() {
  const payment = await pay((await makeShop()).id);
  await settle(payment.id);
  return only();
}

/** What the shop's server reads, once it has checked the signature on its own. */
function read({ headers, raw }: ReceivedEvent) {
  const [, t, v1] = /^t=(\d+),v1=([0-9a-f]+)$/.exec(String(headers["x-heypay-signature"]))!;
  const own = createHmac("sha256", SECRET).update(`${t}.`).update(raw).digest("hex");
  expect(v1).toBe(own);
  return { t: Number(t), id: headers["x-heypay-event-id"], body: JSON.parse(raw.toString()) };
}

describe("the event a payment writes down", () => {
  it("commits with the payment's status, and is rolled back with it", async () => {
    const p = await pay((await makeShop()).id);
    await expect(
      db.$transaction(async (tx) => {
        await applyTransition(tx, p, "SETTLED");
        expect(await tx.webhookDelivery.count()).toBe(1);
        throw new Error("the database went away");
      }),
    ).rejects.toThrow("the database went away");
    expect(await db.webhookDelivery.count()).toBe(0);
    expect((await db.payment.findUniqueOrThrow({ where: { id: p.id } })).status).toBe(p.status);

    await db.$transaction((tx) => applyTransition(tx, p, "SETTLED"));
    expect(await only()).toMatchObject({ type: "PAYMENT_PAID", paymentId: p.id });
  });

  it("is one event, however often the settle job runs", async () => {
    const p = await pay((await makeShop()).id);
    await Promise.allSettled([settle(p.id), settle(p.id), settle(p.id)]);
    await settle(p.id);
    expect((await db.payment.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("SETTLED");
    expect(await db.webhookDelivery.count()).toBe(1);
  });

  it("is not written for a shop with no address, nor for a payment to no shop", async () => {
    for (const p of [await pay((await makeShop({ listening: false })).id), await pay(null)]) {
      await db.$transaction((tx) => applyTransition(tx, p, "SETTLED"));
    }
    expect(await db.webhookDelivery.count()).toBe(0);
  });

  it.each([
    ["QUOTED", 0],
    ["AUTHORIZED", 1],
  ] as const)("for a payment that failed while %s: %i", async (status, events) => {
    const p = await pay((await makeShop()).id, { status });
    await db.$transaction((tx) => applyTransition(tx, p, "FAILED"));
    expect(await db.webhookDelivery.count({ where: { type: "PAYMENT_FAILED" } })).toBe(events);
  });

  it("lets a payment settle even when its event could never be sent", async () => {
    const merchant = await makeShop();
    await db.webhookEndpoint.updateMany({ data: { secretEnc: "broken", url: "not an address" } });
    const p = await pay(merchant.id);
    await settle(p.id);
    expect((await db.payment.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("SETTLED");
    await deliver((await only()).id);
    expect(await only()).toMatchObject({ status: "PENDING", attempts: [{ statusCode: null }] });
  });
});

describe("what the shop's server gets", () => {
  it("a paid order, with the escrow's release, through the queue within seconds", async () => {
    const p = await pay((await makeShop()).id, { order: "TEST" });
    const worker = new Worker(
      QUEUE_NAMES.merchantWebhooks,
      (job) => (job.name === "sweep" ? processWebhookSweepJob() : processDeliverWebhookJob(job)),
      { connection: bullConnection, concurrency: 10 },
    );
    try {
      await settle(p.id);
      await merchantWebhooksQueue.add("sweep", {});
      await vi.waitFor(async () => expect((await only()).status).toBe("DELIVERED"), 5_000);
    } finally {
      await worker.close();
    }

    expect(shop.received).toHaveLength(1);
    const { headers } = shop.received[0]!;
    expect(headers["content-type"]).toBe("application/json");
    expect(headers["user-agent"]).toBe("HeyPay-Webhooks/1");
    const { id, t, body } = read(shop.received[0]!);
    expect(Math.abs(t - Date.now() / 1000)).toBeLessThan(10);
    expect(id).toMatch(/^evt_[0-9a-f]{24}$/);
    expect(body).toMatchObject({
      id,
      type: "payment.paid",
      mode: "TEST",
      data: {
        checkoutStatus: "PAID",
        payment: {
          id: p.id,
          reference: p.reference,
          status: "PAID",
          checkoutId: p.checkoutId,
          orderRef: "order-12",
          amountPhp: "120.00",
          escrow: {
            deposit: { txHash: p.stellarTxHash },
            release: { txHash: "RELEASEHASH1" },
            refund: null,
          },
        },
      },
    });
    expect(Object.keys(body).sort()).toEqual(["createdAt", "data", "id", "mode", "type"]);
    expect(await only()).toMatchObject({
      attemptCount: 1,
      attempts: [{ number: 1, statusCode: 200, error: null }],
    });
  });

  it("a refunded payment, with the escrow's refund", async () => {
    getPayoutStatus.mockResolvedValue({ state: "FAILED", failureCode: "AC01" });
    const p = await pay((await makeShop()).id, { order: "LIVE" });
    await settle(p.id); // the payout failed
    expect(await db.webhookDelivery.count()).toBe(0);
    await settle(p.id); // the refund
    await deliver((await only()).id);
    expect(read(shop.received[0]!).body).toMatchObject({
      type: "payment.refunded",
      mode: "LIVE",
      data: {
        checkoutStatus: "REFUNDED",
        payment: {
          status: "REFUNDED",
          escrow: { release: null, refund: { txHash: "REFUNDHASH" } },
        },
      },
    });
  });

  it("a failed payment whose order can still be paid", async () => {
    const p = await pay((await makeShop()).id, { order: "LIVE", status: "AUTHORIZED" });
    await db.$transaction((tx) => applyTransition(tx, p, "FAILED"));
    await deliver((await only()).id);
    expect(read(shop.received[0]!).body).toMatchObject({
      type: "payment.failed",
      data: { checkoutStatus: "OPEN", payment: { status: "FAILED" } },
    });
  });

  it("a code scanned at the counter, as a live payment with no order", async () => {
    await deliver((await event()).id);
    expect(read(shop.received[0]!).body).toMatchObject({
      mode: "LIVE",
      data: { checkoutStatus: null, payment: { checkoutId: null, orderRef: null } },
    });
  });
});

describe("trying again", () => {
  it("waits longer after each failure, records them all, and stops after the sixth", async () => {
    const { id } = await event();
    shop.status = 500;
    for (const [n, minutes] of [0.5, 2, 10, 60, 360, null].entries()) {
      const before = Date.now();
      await deliver(id);
      const d = await only();
      expect(d.attempts).toHaveLength(n + 1);
      if (minutes === null) {
        expect(d).toMatchObject({ status: "FAILED", nextAttemptAt: null });
        break;
      }
      expect(d.status).toBe("PENDING");
      const waits = d.nextAttemptAt!.getTime() - before;
      expect(waits).toBeGreaterThanOrEqual(minutes * MINUTE);
      expect(waits).toBeLessThan(minutes * MINUTE + 5_000);

      await deliver(id); // too early: nothing is sent
      expect(shop.received).toHaveLength(n + 1);
      await wait(id);
    }
    const attempts = await db.webhookAttempt.findMany({ orderBy: { number: "asc" } });
    expect(attempts.map((a) => [a.number, a.statusCode])).toEqual(
      [1, 2, 3, 4, 5, 6].map((n) => [n, 500]),
    );
  });

  it("sends the same bytes and event id again, signed at the new time", async () => {
    const { id } = await event();
    shop.status = 503;
    await deliver(id);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 45_000 });
    shop.status = 204;
    // The payment looks different by now; the event must not.
    await db.payment.updateMany({ data: { reference: "TXN-CHANGED" } });
    await deliver(id);
    vi.useRealTimers();

    const [first, second] = shop.received;
    expect(second!.raw.equals(first!.raw)).toBe(true);
    expect(read(second!).id).toBe(read(first!).id);
    expect(read(second!).t).toBeGreaterThan(read(first!).t + 40);
    const d = await only();
    expect(d).toMatchObject({ status: "DELIVERED", nextAttemptAt: null });
    expect(d.attempts.map((a) => a.statusCode).sort()).toEqual([204, 503]);
  });

  it("counts a redirect as a failure and does not follow it", async () => {
    const { id } = await event();
    shop.status = 302;
    await deliver(id);
    expect(shop.received).toHaveLength(1);
    expect(await only()).toMatchObject({ status: "PENDING", attempts: [{ statusCode: 302 }] });
  });

  it("sends once when two workers take the same event", async () => {
    const { id } = await event();
    await Promise.all([deliver(id), deliver(id), deliver(id)]);
    expect(shop.received).toHaveLength(1);
    expect(await only()).toMatchObject({ status: "DELIVERED", attemptCount: 1 });
  });

  it("is sent again a minute after a worker died in the middle of an attempt", async () => {
    const { id } = await event();
    // The worker took the event and was never heard of again.
    const spy = vi.spyOn(db.webhookEndpoint, "findUnique").mockRejectedValueOnce(new Error("died"));
    await expect(deliver(id)).rejects.toThrow("died");
    spy.mockRestore();
    expect(shop.received).toHaveLength(0);

    await processWebhookSweepJob();
    expect(await merchantWebhooksQueue.getJobCountByTypes("waiting")).toBe(0);
    await processWebhookSweepJob(new Date(Date.now() + 61_000));
    const [job] = await merchantWebhooksQueue.getJobs(["waiting"]);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61_000 });
    await processDeliverWebhookJob(job!);
    vi.useRealTimers();
    expect(shop.received).toHaveLength(1);
    expect((await only()).status).toBe("DELIVERED");
  });

  it("sends one message when an attempt taken for lost wakes up during the next", async () => {
    const { id } = await event();
    const build = payload.buildWebhookBody;
    let wake!: () => void;
    const asleep = new Promise<void>((done) => (wake = done));
    const started = new Promise<void>((begin) => {
      vi.spyOn(payload, "buildWebhookBody").mockImplementationOnce(async (d) => {
        const body = JSON.stringify({ ...JSON.parse(await build(d)), late: true });
        begin();
        await asleep;
        return body;
      });
    });
    const first = deliver(id);
    await started;
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61_000 });
    await deliver(id);
    wake();
    await first;
    vi.useRealTimers();
    const [one, two] = shop.received;
    expect(two!.raw.equals(one!.raw)).toBe(true);
    expect((await only()).body).toBe(one!.raw.toString());
  });

  it("gives a removed address's waiting events to nobody, also not to a later address", async () => {
    const { id, merchantId } = await event();
    await removeWebhook(merchantId);
    await saveWebhookUrl(merchantId, shop.url);
    await deliver(id);
    expect(shop.received).toHaveLength(0);
    expect(await only()).toMatchObject({ status: "FAILED", nextAttemptAt: null });
  });

  it("fails an event for good, without a request, once the shop removed its address", async () => {
    const { id } = await event();
    await db.webhookEndpoint.deleteMany();
    await deliver(id);
    expect(shop.received).toHaveLength(0);
    expect(await only()).toMatchObject({
      status: "FAILED",
      attempts: [{ statusCode: null, error: "No webhook address is set." }],
    });
  });
});

describe("the sweep", () => {
  const queued = async () =>
    (await merchantWebhooksQueue.getJobs(["waiting"])).map((j) => j.data.deliveryId as string);

  it("queues each due event once, and none that is waiting or finished", async () => {
    const { id } = await event();
    await processWebhookSweepJob();
    await processWebhookSweepJob();
    expect(await queued()).toEqual([id]);

    await merchantWebhooksQueue.obliterate({ force: true });
    shop.status = 500;
    await deliver(id);
    await processWebhookSweepJob();
    expect(await queued()).toEqual([]);
  });

  it("queues an attempt again after a job for it came to nothing", async () => {
    const { id } = await event();
    const broken = new Worker(
      QUEUE_NAMES.merchantWebhooks,
      async () => {
        throw new Error("the database went away");
      },
      { connection: bullConnection },
    );
    await processWebhookSweepJob();
    await vi.waitFor(async () => expect(await merchantWebhooksQueue.count()).toBe(0));
    await broken.close();
    await processWebhookSweepJob();
    expect(await queued()).toEqual([id]);
  });

  it("stays one schedule when it is asked for again, and comes back after Redis lost it", async () => {
    const waiting = () => merchantWebhooksQueue.getJobCountByTypes("waiting", "delayed");
    await scheduleWebhookSweep();
    await scheduleWebhookSweep();
    expect(await merchantWebhooksQueue.getRepeatableJobs()).toHaveLength(1);
    expect(await waiting()).toBe(1);

    await merchantWebhooksQueue.obliterate({ force: true });
    expect(await waiting()).toBe(0);
    await scheduleWebhookSweep();
    expect(await waiting()).toBe(1);
    await merchantWebhooksQueue.obliterate({ force: true });
  });

  it("leaves room for other shops when one has many events", async () => {
    const busy = await makeShop();
    for (let i = 0; i < 12; i++) await settle((await pay(busy.id)).id);
    const other = await pay((await makeShop()).id);
    await settle(other.id);
    await processWebhookSweepJob();
    const ids = await queued();
    expect(ids.length).toBeLessThan(10);
    const theirs = await db.webhookDelivery.findFirstOrThrow({ where: { paymentId: other.id } });
    expect(ids).toContain(theirs.id);
  });
});
