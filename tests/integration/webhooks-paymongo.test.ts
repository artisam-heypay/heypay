import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { resetDb, makePayer } from "../helpers/db";
import { db } from "@/server/db";
import { newPaymentReference } from "@/server/payments/reference";
import type { PaymentStatus } from "@/generated/prisma/client";

const { enqueueSettle } = vi.hoisted(() => ({ enqueueSettle: vi.fn(async (_id: string) => {}) }));
vi.mock("@/server/queue/queues", () => ({ enqueueSettle: (id: string) => enqueueSettle(id) }));

import { POST } from "@/app/api/webhooks/paymongo/route";

const noParams = { params: Promise.resolve({}) };
const event = (type: string, resource: unknown) =>
  new NextRequest("http://localhost/api/webhooks/paymongo", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ data: { id: "evt_1", attributes: { type, data: resource } } }),
  });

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

beforeEach(() => {
  vi.clearAllMocks();
  return resetDb();
});

describe("PayMongo webhook", () => {
  it("re-checks the payout a transfer event names, whatever status it claims", async () => {
    const payment = await makePayment();
    const res = await POST(
      event("transfer.outward.successful", { id: "tr_1", attributes: { status: "succeeded" } }),
      noParams,
    );
    expect(res.status).toBe(200);
    expect(enqueueSettle).toHaveBeenCalledWith(payment.id);
    const after = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(after.status).toBe("PAYOUT_SUBMITTED");
  });

  it("finds the payout by transfer_id on an event about another resource", async () => {
    const payment = await makePayment();
    await POST(event("qr.paid", { id: "qr_1", attributes: { transfer_id: "tr_1" } }), noParams);
    expect(enqueueSettle).toHaveBeenCalledWith(payment.id);
  });

  it("does nothing for a transfer it does not know or a payment no longer waiting", async () => {
    await makePayment("SETTLED");
    const res = await POST(event("transfer.outward.failed", { id: "tr_1" }), noParams);
    expect(await res.json()).toMatchObject({ ok: true, unmatched: true });
    expect(enqueueSettle).not.toHaveBeenCalled();
  });

  it("ignores other events and refuses a malformed body", async () => {
    await makePayment();
    await POST(event("payment.paid", { id: "tr_1" }), noParams);
    expect(enqueueSettle).not.toHaveBeenCalled();
    const bad = new NextRequest("http://localhost/api/webhooks/paymongo", {
      method: "POST",
      body: "not json",
    });
    expect((await POST(bad, noParams)).status).toBe(400);
  });
});
