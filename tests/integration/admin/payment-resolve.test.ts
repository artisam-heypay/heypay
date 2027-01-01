import { asAdmin, asPayer, makeRequest, seedPayment, resetDb } from "./helpers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dec } from "@/lib/money";
import { db } from "@/server/db";
import * as queues from "@/server/queue/queues";

const { getPayoutStatus, createPayout } = vi.hoisted(() => ({
  getPayoutStatus: vi.fn(),
  createPayout: vi.fn(),
}));
vi.mock("@/server/rails/qr", async (orig) => ({
  ...(await orig<typeof import("@/server/rails/qr")>()),
  payoutRailFor: () => ({ getPayoutStatus }),
}));
vi.mock("@/server/rails", async (orig) => ({
  ...(await orig<typeof import("@/server/rails")>()),
  rail: { createPayout },
}));
vi.mock("@/server/crypto/envelope", async (orig) => ({
  ...(await orig<typeof import("@/server/crypto/envelope")>()),
  decryptSecret: () => "1234567890",
}));

import {
  PaymongoAmbiguousError,
  PaymongoPreSendError,
  PaymongoResponseMismatchError,
} from "@/server/rails/paymongo";
import { PayoutNotFoundError } from "@/server/rails/provider";

import { POST } from "@/app/api/admin/payments/[id]/resolve/route";
import { POST as RETRY } from "@/app/api/admin/payments/[id]/retry/route";
import {
  escalatePayoutManualReview,
  processSettleJob,
  isPaymentUnderManualReview,
  resolvePayoutManualReview,
} from "@/server/queue/jobs/settle";

/** A payment on hold because nobody can tell whether its merchant was paid. */
async function heldPayment(payoutRef?: string) {
  const p = await seedPayment({ status: "STELLAR_CONFIRMED", amountPhp: dec("100.00") });
  await db.payment.update({
    where: { id: p.id },
    data: { payoutRequestedAt: new Date(), payoutRef },
  });
  await escalatePayoutManualReview(p, "payout_lookup_inconclusive");
  expect(await isPaymentUnderManualReview(p.id)).toBe(true);
  return p.id;
}

const call = (id: string, body: unknown, post = POST) =>
  post(makeRequest("POST", `/api/admin/payments/${id}/resolve`, body), {
    params: Promise.resolve({ id }),
  });
const reload = (id: string) => db.payment.findUniqueOrThrow({ where: { id } });

describe("POST /api/admin/payments/[id]/resolve", () => {
  let enqueue: ReturnType<typeof vi.spyOn>;
  beforeEach(async () => {
    await resetDb();
    getPayoutStatus.mockReset();
    createPayout.mockReset().mockRejectedValue(new PayoutNotFoundError("TXN"));
    enqueue = vi.spyOn(queues, "enqueueSettle").mockResolvedValue();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("paid: follows the transfer the admin found, once the provider confirms it", async () => {
    const admin = await asAdmin();
    const id = await heldPayment();
    getPayoutStatus.mockResolvedValue({ state: "SETTLED", netPhp: dec("100.00") });
    const res = await call(id, { outcome: "paid", payoutRef: "tr_found" });
    expect(res.status).toBe(200);
    expect(await reload(id)).toMatchObject({
      status: "PAYOUT_SUBMITTED",
      payoutRef: "tr_found",
      failureReason: null,
    });
    expect(await isPaymentUnderManualReview(id)).toBe(false);
    expect(enqueue).toHaveBeenCalledWith(id);
    const log = await db.auditLog.findFirst({
      where: { action: "payment.payout_manual_review_resolved", target: id },
    });
    expect(log?.actorId).toBe(admin.id);
  });

  it("not paid: refunds the payer", async () => {
    await asAdmin();
    const id = await heldPayment();
    expect((await call(id, { outcome: "not_paid" })).status).toBe(200);
    expect((await reload(id)).status).toBe("REFUND_PENDING");
    expect(await isPaymentUnderManualReview(id)).toBe(false);
  });

  it.each([
    ["not_paid", { state: "SETTLED", netPhp: dec("100.00") }],
    ["not_paid", { state: "PENDING" }],
    ["paid", { state: "FAILED" }],
    ["paid", { state: "SETTLED", netPhp: dec("50.00") }],
  ])("refuses %s when the provider says %o", async (outcome, status) => {
    await asAdmin();
    const id = await heldPayment("tr_known");
    getPayoutStatus.mockResolvedValue(status);
    expect((await call(id, { outcome })).status).toBe(409);
    expect((await reload(id)).status).toBe("STELLAR_CONFIRMED");
    expect(await isPaymentUnderManualReview(id)).toBe(true);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("refuses a transfer that paid another payment, and one it is not told", async () => {
    await asAdmin();
    await db.payment.update({
      where: { id: (await seedPayment()).id },
      data: { payoutRef: "tr_taken" },
    });
    const id = await heldPayment();
    expect((await call(id, { outcome: "paid", payoutRef: "tr_taken" })).status).toBe(409);
    expect((await call(id, { outcome: "paid" })).status).toBe(400);
    expect(await isPaymentUnderManualReview(id)).toBe(true);
  });

  it("refuses a transfer the provider made for another payment", async () => {
    await asAdmin();
    const id = await heldPayment();
    getPayoutStatus.mockResolvedValue({
      state: "SETTLED",
      netPhp: dec("100.00"),
      madeFor: "TXN-OTHER",
    });
    expect((await call(id, { outcome: "paid", payoutRef: "tr_other" })).status).toBe(409);
    expect(await isPaymentUnderManualReview(id)).toBe(true);
  });

  it("not paid: refused when the provider finds a transfer by the reference", async () => {
    await asAdmin();
    const id = await heldPayment();
    createPayout.mockResolvedValue({ payoutRef: "tr_lost" });
    getPayoutStatus.mockResolvedValue({ state: "SETTLED", netPhp: dec("100.00") });
    expect((await call(id, { outcome: "not_paid" })).status).toBe(409);
    expect(createPayout).toHaveBeenCalledWith(expect.objectContaining({ onlyExisting: true }));
    // Told it was paid instead, it needs no id: the transfer is already found.
    expect((await call(id, { outcome: "paid" })).status).toBe(200);
    expect((await reload(id)).payoutRef).toBe("tr_lost");
  });

  it("not paid: refused when the transfer found went to the account the merchant had then", async () => {
    await asAdmin();
    const id = await heldPayment();
    createPayout.mockRejectedValue(
      new PaymongoResponseMismatchError("differs in destination account", "tr_old_account"),
    );
    getPayoutStatus.mockResolvedValue({ state: "SETTLED", netPhp: dec("100.00") });
    expect((await call(id, { outcome: "not_paid" })).status).toBe(409);
    expect((await call(id, { outcome: "paid" })).status).toBe(200);
    expect((await reload(id)).payoutRef).toBe("tr_old_account");
  });

  it("not paid: refunds when the payout could never be sent as it stands", async () => {
    await asAdmin();
    const id = await heldPayment();
    // How the PayMongo rail reports, on a retry, details it refuses to send at all.
    createPayout.mockRejectedValue(
      new PaymongoAmbiguousError("after an earlier attempt", new PaymongoPreSendError("bank code")),
    );
    expect((await call(id, { outcome: "not_paid" })).status).toBe(200);
    expect((await reload(id)).status).toBe("REFUND_PENDING");
  });

  it("not paid: waits while the provider cannot be asked", async () => {
    await asAdmin();
    const id = await heldPayment();
    createPayout.mockRejectedValue(new PaymongoAmbiguousError("lookup failed", new Error("503")));
    expect((await call(id, { outcome: "not_paid" })).status).toBe(409);
    expect(await isPaymentUnderManualReview(id)).toBe(true);
  });

  it("not paid: the admin's word counts when the provider's answer contradicts itself", async () => {
    await asAdmin();
    const id = await heldPayment("tr_odd");
    getPayoutStatus.mockRejectedValue(new PaymongoResponseMismatchError("no currency"));
    expect((await call(id, { outcome: "paid" })).status).toBe(409);
    expect((await call(id, { outcome: "not_paid" })).status).toBe(200);
    expect((await reload(id)).status).toBe("REFUND_PENDING");
  });

  it("answers a hold once, and nothing that is not on hold", async () => {
    await asAdmin();
    const id = await heldPayment();
    const both = await Promise.all([
      call(id, { outcome: "not_paid" }),
      call(id, { outcome: "not_paid" }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const open = await seedPayment({ status: "STELLAR_CONFIRMED" });
    expect((await call(open.id, { outcome: "not_paid" })).status).toBe(409);
  });

  it("can be put on hold again after an answer", async () => {
    const admin = await asAdmin();
    const id = await heldPayment();
    getPayoutStatus.mockResolvedValue({ state: "SETTLED", netPhp: dec("100.00") });
    await resolvePayoutManualReview(id, { outcome: "paid", payoutRef: "tr_x" }, admin);
    await escalatePayoutManualReview(await reload(id), "payout_response_mismatch");
    expect(await isPaymentUnderManualReview(id)).toBe(true);
  });

  it("stays answered when an earlier attempt to save the hold runs again", async () => {
    await asAdmin();
    const id = await heldPayment();
    const { reference } = await reload(id);
    const reason = "payout_lookup_inconclusive";
    const saved = { reference, reason, decidedAt: new Date(Date.now() - 1_000).toISOString() };
    expect((await call(id, { outcome: "not_paid" })).status).toBe(200);
    enqueue.mockClear();

    await processSettleJob({ data: { paymentId: id, persistManualReview: saved } });
    expect(await isPaymentUnderManualReview(id)).toBe(false);
    expect((await reload(id)).failureReason).not.toMatch(/^manual_review:/);
    expect(enqueue).toHaveBeenCalledWith(id, { delayMs: expect.any(Number) }); // settlement goes on

    // A hold decided after the answer is a new one.
    const later = { ...saved, decidedAt: new Date(Date.now() + 1_000).toISOString() };
    await processSettleJob({ data: { paymentId: id, persistManualReview: later } });
    expect(await isPaymentUnderManualReview(id)).toBe(true);
  });

  it("keeps a newer hold when an older, answered one runs again", async () => {
    await asAdmin();
    const id = await heldPayment();
    const { reference } = await reload(id);
    const hold = (reason: string, ms: number) => ({
      reference,
      reason,
      decidedAt: new Date(Date.now() + ms).toISOString(),
    });
    expect((await call(id, { outcome: "not_paid" })).status).toBe(200);
    const persistManualReview = hold("older", -1_000);
    // This worker still has the older one in memory, from a try while the database was down.
    vi.spyOn(db.auditLog, "findFirst").mockRejectedValueOnce(new Error("down"));
    await processSettleJob({ data: { paymentId: id, persistManualReview } });
    vi.spyOn(queues, "getPendingManualReviewHold").mockResolvedValueOnce(hold("newer", 1_000));
    await processSettleJob({ data: { paymentId: id, persistManualReview } });
    expect((await reload(id)).failureReason).toBe("manual_review:newer");
  });

  it("paid: a transfer for another amount counts only when the admin names that amount", async () => {
    await asAdmin();
    const id = await heldPayment("tr_short");
    getPayoutStatus.mockResolvedValue({ state: "SETTLED", netPhp: dec("95.00") });
    expect((await call(id, { outcome: "paid" })).status).toBe(409);
    expect((await call(id, { outcome: "paid", paidPhp: "96" })).status).toBe(409);
    expect((await call(id, { outcome: "paid", paidPhp: "0" })).status).toBe(400);
    expect((await call(id, { outcome: "paid", paidPhp: "95" })).status).toBe(200);
    await processSettleJob({ data: { paymentId: id } });
    const p = await reload(id);
    expect([p.status, p.netSettledPhp?.toFixed(2)]).toEqual(["SETTLED", "95.00"]);
  });

  it("does not let a retry around the hold", async () => {
    await asAdmin();
    const id = await heldPayment();
    expect((await call(id, {}, RETRY)).status).toBe(409);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("is for admins, and in production only once they changed their password", async () => {
    const id = await heldPayment();
    await asPayer();
    expect((await call(id, { outcome: "not_paid" })).status).toBe(403);
    const admin = await asAdmin();
    vi.stubEnv("NODE_ENV", "production");
    expect((await call(id, { outcome: "not_paid" })).status).toBe(403);
    await db.auditLog.create({ data: { actorId: admin.id, action: "auth.password.change" } });
    expect((await call(id, { outcome: "not_paid" })).status).toBe(200);
  });
});
