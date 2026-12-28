// The email a shop gets when a customer pays it: from the settle job, through the real
// queue in Redis, to what Brevo is asked to send. Only the payout rail, the Stellar
// network and Brevo's HTTP API are stand-ins.
import { Worker } from "bullmq";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeMerchant, makePayer, resetDb } from "../helpers/db";
import { db } from "@/server/db";
import { dec } from "@/lib/money";
import { encryptSecret } from "@/server/crypto/envelope";
import { newPaymentReference } from "@/server/payments/reference";
import type { PaymentStatus } from "@/generated/prisma/client";

const { getPayoutStatus, createPayout } = vi.hoisted(() => ({
  getPayoutStatus: vi.fn(),
  createPayout: vi.fn(),
}));
vi.mock("@/server/rails", () => ({
  fastSettleEnabled: () => false,
  rail: { getPayoutStatus, createPayout },
}));
vi.mock("@/server/stellar/wallet", () => ({
  walletService: {
    sendAsset: async () => ({ txHash: "REFUNDHASH" }),
    confirmTx: async () => true,
  },
}));

import {
  bullConnection,
  merchantPaidEmailQueue,
  QUEUE_NAMES,
  settleQueue,
} from "@/server/queue/queues";
import { processMerchantPaidEmailJob } from "@/server/queue/jobs/merchant-paid-email";
import { processSettleJob } from "@/server/queue/jobs/settle";

const SHOP_EMAIL = "aling.nena@example.com";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type Message = {
  to: { email: string }[];
  subject: string;
  textContent: string;
  htmlContent: string;
  headers: { idempotencyKey: string };
};

/** Brevo as its docs describe it: a key it has already taken is refused, not sent again. */
const brevo = {
  mode: "up" as "up" | "down" | "answer lost",
  requests: 0,
  inbox: [] as Message[],
  async fetch(url: string, init: RequestInit): Promise<Response> {
    if (url !== "https://api.brevo.com/v3/smtp/email") throw new Error(`unexpected call: ${url}`);
    brevo.requests++;
    if (brevo.mode === "down") return new Response("unavailable", { status: 503 });
    const message = JSON.parse(String(init.body)) as Message;
    const key = message.headers.idempotencyKey;
    if (!UUID.test(key)) return Response.json({ code: "invalid_parameter" }, { status: 400 });
    if (brevo.inbox.some((sent) => sent.headers.idempotencyKey === key)) {
      return Response.json({ code: "duplicate_parameter", message: "used" }, { status: 400 });
    }
    brevo.inbox.push(message);
    if (brevo.mode === "answer lost") throw new DOMException("timed out", "TimeoutError");
    return Response.json({ messageId: "<1@brevo>" }, { status: 201 });
  },
};

/** A payment whose payout the rail has accepted, or one already in another status. */
async function makePayment(
  opts: {
    payoutEmail?: string | null;
    payoutRef?: string;
    status?: PaymentStatus;
    settledAt?: Date;
    noMerchant?: boolean;
  } = {},
) {
  const { user, wallet } = await makePayer({ cachedXlm: "91.6666566" });
  const { merchant } = await makeMerchant({
    accountNumber: "9988776655",
    payoutEmail: opts.payoutEmail === undefined ? SHOP_EMAIL : opts.payoutEmail,
  });
  const payment = await db.payment.create({
    data: {
      reference: newPaymentReference(),
      payerId: user.id,
      merchantId: opts.noMerchant ? null : merchant.id,
      amountPhp: "1250.00",
      quotedRate: "12.00000000",
      amountAsset: "8.3333334",
      networkFeeXlm: "0.0000100",
      stellarTxHash: "DEPOSITHASH",
      payoutRef: opts.payoutRef ?? "tr_abc123",
      status: opts.status ?? "PAYOUT_SUBMITTED",
      settledAt: opts.settledAt ?? (opts.status ? new Date() : null),
    },
  });
  return { user, wallet, payment };
}

const settle = (paymentId: string) => processSettleJob({ data: { paymentId } });
const read = (id: string) => db.payment.findUniqueOrThrow({ where: { id } });

/** Runs every email job that is waiting, a retry's delay included, until none is left to run now. */
async function runEmailQueue() {
  await merchantPaidEmailQueue.promoteJobs();
  await vi.waitFor(
    async () => {
      const { waiting, active } = await merchantPaidEmailQueue.getJobCounts("waiting", "active");
      expect([waiting, active]).toEqual([0, 0]);
    },
    { timeout: 5_000, interval: 20 },
  );
}

let worker: Worker;
beforeAll(async () => {
  worker = new Worker(
    QUEUE_NAMES.merchantPaidEmail,
    (job) => processMerchantPaidEmailJob({ data: job.data }),
    { connection: bullConnection },
  );
  await worker.waitUntilReady();
});
afterAll(async () => {
  await worker.close();
});

beforeEach(async () => {
  await merchantPaidEmailQueue.obliterate({ force: true });
  await settleQueue.obliterate({ force: true });
  await resetDb();
  brevo.mode = "up";
  brevo.requests = 0;
  brevo.inbox = [];
  getPayoutStatus.mockReset().mockResolvedValue({ state: "SETTLED", netPhp: dec("1250") });
  createPayout.mockReset();
  vi.stubGlobal("fetch", vi.fn(brevo.fetch));
  vi.stubEnv("BREVO_API_KEY", "xkeysib-test");
  vi.stubEnv("EMAIL_FROM", "HeyPay <hello@heypay.test>");
  vi.stubEnv("APP_URL", "https://heypay.test/");
  vi.stubEnv("HEYPAY_TREASURY_SECRET_ENC", encryptSecret("STREASURY"));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the email a shop gets for a payment", () => {
  it("is sent when the payment settles", async () => {
    const { payment } = await makePayment();
    expect(brevo.requests).toBe(0);
    await settle(payment.id);
    await runEmailQueue();
    expect((await read(payment.id)).status).toBe("SETTLED");
    expect(brevo.inbox.map((message) => message.to)).toEqual([[{ email: SHOP_EMAIL }]]);
  });

  it("goes to the saved address, with what the shop needs to find the payment", async () => {
    const { user, wallet, payment } = await makePayment({
      status: "SETTLED",
      // The morning of the 28th in the Philippines.
      settledAt: new Date("2026-12-27T23:30:00Z"),
    });
    await settle(payment.id);
    await runEmailQueue();

    expect(brevo.inbox).toHaveLength(1);
    const [message] = brevo.inbox;
    expect(message!.to).toEqual([{ email: SHOP_EMAIL }]);
    expect(message!.subject).toContain("₱1,250.00");
    for (const body of [message!.textContent, message!.htmlContent]) {
      expect(body).toContain("₱1,250.00");
      expect(body).toMatch(/Dec 28, 2026, 7:30\sAM/);
      expect(body).toContain("Philippine time");
      expect(body).toContain(payment.reference);
      expect(body).toContain("tr_abc123");
      expect(body).toContain("https://heypay.test/merchant/transactions");
    }

    const sent = JSON.stringify(message);
    for (const secret of [
      user.id,
      user.username!,
      wallet.stellarPublicKey,
      "DEPOSITHASH",
      "9988776655",
    ]) {
      expect(sent).not.toContain(secret);
    }
  });

  it("is sent once, however often the settle job and the email job run again", async () => {
    const { payment } = await makePayment();
    await Promise.all([settle(payment.id), settle(payment.id)]);
    await runEmailQueue();
    expect(brevo.requests).toBe(1);

    await settle(payment.id);
    await merchantPaidEmailQueue.obliterate({ force: true }); // forget the finished job too
    await settle(payment.id);
    await runEmailQueue();
    await processMerchantPaidEmailJob({ data: { paymentId: payment.id } });

    expect(brevo.requests).toBe(1);
  });

  it("is sent once when two email jobs for the payment run at the same moment", async () => {
    const { payment } = await makePayment({ status: "SETTLED" });
    const run = () => processMerchantPaidEmailJob({ data: { paymentId: payment.id } });
    await Promise.all([run(), run(), run()]);
    expect(brevo.requests).toBe(1);
  });

  it("is still sent when the worker died after settling, before queueing it", async () => {
    const { payment } = await makePayment({ status: "SETTLED" });
    await settle(payment.id); // BullMQ runs a dead worker's job again
    await runEmailQueue();
    expect(brevo.inbox).toHaveLength(1);
  });

  it("is not sent when the payout failed and the payer was refunded", async () => {
    getPayoutStatus.mockResolvedValue({ state: "FAILED", failureCode: "INVALID_DESTINATION" });
    const { payment } = await makePayment();
    await settle(payment.id);
    await settle(payment.id);
    expect((await read(payment.id)).status).toBe("REFUNDED");
    await runEmailQueue();
    expect(brevo.requests).toBe(0);
  });

  it.each(["PAYOUT_SUBMITTED", "REFUND_PENDING", "REFUNDED", "FAILED", "CANCELLED"] as const)(
    "is not sent for a payment that is %s",
    async (status) => {
      const { payment } = await makePayment({ status });
      await processMerchantPaidEmailJob({ data: { paymentId: payment.id } });
      expect(brevo.requests).toBe(0);
    },
  );

  it("is not sent on the Xendit rail, which sends its own receipt", async () => {
    const { payment } = await makePayment({
      payoutRef: "disb-7baa7335-a0b2-4678-bb8c-318c0167f332",
    });
    await settle(payment.id);
    await runEmailQueue();
    expect((await read(payment.id)).status).toBe("SETTLED");
    expect(brevo.requests).toBe(0);
  });

  it.each([
    ["the shop saved no address", { payoutEmail: null }],
    ["the payment has no shop", { noMerchant: true }],
  ])("is not sent when %s", async (_why, opts) => {
    const { payment } = await makePayment(opts);
    await settle(payment.id);
    await runEmailQueue();
    expect((await read(payment.id)).status).toBe("SETTLED");
    expect(brevo.requests).toBe(0);
    expect(await merchantPaidEmailQueue.getFailedCount()).toBe(0);
  });
});

describe("when the email cannot be sent", () => {
  it.each([
    ["Brevo is down", () => void (brevo.mode = "down"), () => void (brevo.mode = "up")],
    [
      "Brevo is not configured",
      () => {
        vi.stubEnv("NODE_ENV", "production");
        vi.stubEnv("BREVO_API_KEY", "");
      },
      () => vi.stubEnv("BREVO_API_KEY", "xkeysib-test"),
    ],
  ])("settles all the same and tries again later: %s", async (_why, breakIt, fixIt) => {
    breakIt();
    const { payment } = await makePayment();
    await settle(payment.id);
    await runEmailQueue();
    await runEmailQueue();
    expect(brevo.inbox).toHaveLength(0);
    expect(await read(payment.id)).toMatchObject({ status: "SETTLED", merchantEmailedAt: null });

    fixIt();
    await runEmailQueue();
    expect(brevo.inbox).toHaveLength(1);
    expect((await read(payment.id)).status).toBe("SETTLED");
    expect(createPayout).not.toHaveBeenCalled();
  });

  it("keeps trying through an outage of a quarter of an hour", async () => {
    brevo.mode = "down";
    const { payment } = await makePayment();
    await settle(payment.id);
    let waitedMs = 0;
    for (;;) {
      await runEmailQueue();
      const job = await merchantPaidEmailQueue.getJob(payment.id);
      if (await job!.isFailed()) break;
      waitedMs += job!.delay;
    }
    expect(waitedMs).toBeGreaterThan(15 * 60_000);
    // Past half an hour Brevo no longer knows the key, and a repeat would be a second email.
    expect(waitedMs).toBeLessThan(25 * 60_000);
  });

  it("queues it again when a later look at the payment finds the tries used up", async () => {
    const { payment } = await makePayment({ status: "SETTLED" });
    brevo.mode = "down";
    await merchantPaidEmailQueue.add(
      "email",
      { paymentId: payment.id },
      { jobId: payment.id, attempts: 1 },
    );
    await runEmailQueue();
    expect(await merchantPaidEmailQueue.getFailedCount()).toBe(1);

    brevo.mode = "up";
    await settle(payment.id);
    await runEmailQueue();
    expect(brevo.inbox).toHaveLength(1);
  });

  it("does not send a second one when Brevo took the first but its answer was lost", async () => {
    brevo.mode = "answer lost";
    const { payment } = await makePayment();
    await settle(payment.id);
    await runEmailQueue();
    brevo.mode = "up";
    await runEmailQueue();

    expect(brevo.requests).toBe(2);
    expect(brevo.inbox).toHaveLength(1);
    expect((await read(payment.id)).merchantEmailedAt).not.toBeNull();
    expect(await merchantPaidEmailQueue.getDelayedCount()).toBe(0);
  });

  it("settles all the same, and reports it, when the email cannot even be queued", async () => {
    vi.spyOn(merchantPaidEmailQueue, "add").mockRejectedValue(new Error("redis is down"));
    const { payment } = await makePayment();
    await expect(settle(payment.id)).resolves.toBeUndefined();
    await expect(settle(payment.id)).resolves.toBeUndefined();
    expect((await read(payment.id)).status).toBe("SETTLED");
    const reported = vi
      .mocked(console.error)
      .mock.calls.filter(([, context]) => JSON.stringify(context)?.includes("redis is down"));
    expect(reported).toHaveLength(2);
    expect(createPayout).not.toHaveBeenCalled();
  });

  it("keeps the shop's address out of the log", async () => {
    brevo.mode = "down";
    const { payment } = await makePayment();
    await settle(payment.id);
    await runEmailQueue();
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).toContain("send refused");
    expect(logged).not.toContain(SHOP_EMAIL);
  });
});
