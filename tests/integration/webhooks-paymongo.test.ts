import { createHmac } from "node:crypto";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { resetDb, makePayer } from "../helpers/db";
import { db } from "@/server/db";
import { newPaymentReference } from "@/server/payments/reference";
import type { PaymentStatus } from "@/generated/prisma/client";

const { enqueueSettle } = vi.hoisted(() => ({ enqueueSettle: vi.fn(async (_id: string) => {}) }));
vi.mock("@/server/queue/queues", () => ({ enqueueSettle: (id: string) => enqueueSettle(id) }));

import { POST } from "@/app/api/webhooks/paymongo/route";

const noParams = { params: Promise.resolve({}) };
const SECRET = "whsk_test_secret";
const nowSec = () => Math.floor(Date.now() / 1000);

/** The header PayMongo sends for `body`: `te` signs a test-mode event, `li` a live one. */
function signature(body: string, opts: { t?: number; secret?: string; live?: boolean } = {}) {
  const t = opts.t ?? nowSec();
  const hex = createHmac("sha256", opts.secret ?? SECRET)
    .update(`${t}.${body}`)
    .digest("hex");
  return opts.live ? `t=${t},te=,li=${hex}` : `t=${t},te=${hex},li=`;
}

const post = (body: string, header: string | null = signature(body)) =>
  POST(
    new NextRequest("http://localhost/api/webhooks/paymongo", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(header !== null && { "paymongo-signature": header }),
      },
      body,
    }),
    noParams,
  );
const payload = (type: string, resource: unknown) =>
  JSON.stringify({ data: { id: "evt_1", attributes: { type, data: resource } } });
const event = (type: string, resource: unknown) => post(payload(type, resource));

async function makePayment(status: PaymentStatus = "PAYOUT_SUBMITTED") {
  const { user } = await makePayer({ cachedXlm: "10.0000000" });
  return db.payment.create({
    data: {
      reference: newPaymentReference(),
      payerId: user.id,
      qrphRaw: "000201QR",
      amountPhp: "100.00",
      quotedRate: "12.00000000",
      amountAsset: "8.3333334",
      status,
      payoutRef: "tr_1",
    },
  });
}

afterEach(() => vi.unstubAllEnvs());
beforeEach(() => {
  vi.stubEnv("PAYMONGO_WEBHOOK_SECRET", SECRET);
  vi.clearAllMocks();
  return resetDb();
});

describe("PayMongo webhook", () => {
  it("re-checks the payout a transfer event names, whatever status it claims", async () => {
    const payment = await makePayment();
    const res = await event("transfer.outward.successful", {
      id: "tr_1",
      attributes: { status: "succeeded" },
    });
    expect(res.status).toBe(200);
    expect(enqueueSettle).toHaveBeenCalledWith(payment.id);
    const after = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(after.status).toBe("PAYOUT_SUBMITTED");
  });

  it("finds the payout by transfer_id on an event about another resource", async () => {
    const payment = await makePayment();
    await event("qr.paid", { id: "qr_1", attributes: { transfer_id: "tr_1" } });
    expect(enqueueSettle).toHaveBeenCalledWith(payment.id);
  });

  it("does nothing for a transfer it does not know or a payment no longer waiting", async () => {
    await makePayment("SETTLED");
    const res = await event("transfer.outward.failed", { id: "tr_1" });
    expect(await res.json()).toMatchObject({ ok: true, unmatched: true });
    expect(enqueueSettle).not.toHaveBeenCalled();
  });

  it("ignores other events and refuses a malformed body", async () => {
    await makePayment();
    await event("payment.paid", { id: "tr_1" });
    expect(enqueueSettle).not.toHaveBeenCalled();
    expect((await post("not json")).status).toBe(400);
  });

  it("takes a live-mode signature", async () => {
    const payment = await makePayment();
    const body = payload("transfer.outward.failed", { id: "tr_1" });
    expect((await post(body, signature(body, { live: true }))).status).toBe(200);
    expect(enqueueSettle).toHaveBeenCalledWith(payment.id);
  });

  describe("refuses with 401 and re-checks nothing", () => {
    const body = payload("transfer.outward.successful", { id: "tr_1" });
    const other = payload("transfer.outward.failed", { id: "tr_1" });
    it.each<[string, () => string | null]>([
      ["no signature", () => null],
      ["an unreadable header", () => "garbage"],
      ["empty signatures", () => `t=${nowSec()},te=,li=`],
      ["another secret's signature", () => signature(body, { secret: "whsk_other" })],
      ["a signature for a different body", () => signature(other)],
      ["a signature over six minutes old", () => signature(body, { t: nowSec() - 6 * 60 })],
      ["a signature from the future", () => signature(body, { t: nowSec() + 6 * 60 })],
      [
        "an old signature given a new time",
        () => signature(body, { t: nowSec() - 3600 }).replace(/^t=\d+/, `t=${nowSec()}`),
      ],
    ])("%s", async (_name, header) => {
      await makePayment();
      expect((await post(body, header())).status).toBe(401);
      expect(enqueueSettle).not.toHaveBeenCalled();
    });

    it("everything, while no webhook secret is set", async () => {
      vi.stubEnv("PAYMONGO_WEBHOOK_SECRET", "");
      await makePayment();
      expect((await post(body, signature(body, { secret: "" }))).status).toBe(401);
      expect(enqueueSettle).not.toHaveBeenCalled();
    });
  });
});
