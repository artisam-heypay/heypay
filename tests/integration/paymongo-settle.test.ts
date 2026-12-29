// The payout half of a payment with PayMongo's own rail in place: the signed webhook,
// the settle job and the escrow call it ends in. Only PayMongo's HTTP API and the
// Stellar network are stand-ins.
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { makeMerchant, makePayer, resetDb } from "../helpers/db";
import { db } from "@/server/db";
import { dec } from "@/lib/money";
import { encryptSecret } from "@/server/crypto/envelope";
import { newPaymentReference } from "@/server/payments/reference";
import { personalQr, PERSONAL_CODES } from "../helpers/qrph";

vi.hoisted(() => {
  // Read once, when the rail is chosen.
  process.env.PAYMENT_RAIL = "paymongo";
  process.env.PAYMONGO_SECRET_KEY = "sk_test_integration";
  process.env.PAYMONGO_SOURCE_ACCOUNT_NUMBER = "0000000001";
  process.env.PAYMONGO_SOURCE_ACCOUNT_NAME = "HeyPay Inc.";
});

const { queued, emails, escrow } = vi.hoisted(() => ({
  queued: [] as string[],
  emails: [] as string[],
  escrow: {
    release: vi.fn(),
    refund: vi.fn(),
    getJob: vi.fn(),
    getLatestLedger: vi.fn(async () => 50),
    getFeeCharged: vi.fn(async () => null),
  },
}));
vi.mock("@/server/queue/queues", () => ({
  enqueueSettle: async (id: string) => void queued.push(id),
  enqueueMerchantPaidEmail: async (id: string) => void emails.push(id),
}));
vi.mock("@/server/stellar/escrow", async (original) => ({
  ...(await original<typeof import("@/server/stellar/escrow")>()),
  escrowFor: () => escrow,
}));

import { POST } from "@/app/api/webhooks/paymongo/route";
import { processSettleJob, resolvePayoutManualReview } from "@/server/queue/jobs/settle";
import { escrowJobId } from "@/server/stellar/escrow";

const WEBHOOK_SECRET = "whsk_integration";

/** PayMongo's transfers, by id: created by the payout, moved on by the test. */
const transfers = new Map<string, Record<string, unknown>>();

/** PayMongo turns down every scanned code, as it does an expired one. */
let refusesCodes = false;
/** PayMongo pays a scanned code, but its answer never arrives. */
let losesAnswers = false;

async function paymongoApi(url: string, init: RequestInit = {}): Promise<Response> {
  const { pathname } = new URL(url);
  if (init.method === "POST" && pathname === "/v2/batch_transfers") {
    const sent = JSON.parse(String(init.body)).transfers[0];
    const transfer = { ...sent, id: `tr_${transfers.size + 1}`, status: "pending", fee: 0 };
    transfers.set(transfer.id, transfer);
    return Response.json({ data: { id: "batch_tr_1", transfers: [transfer] } }, { status: 201 });
  }
  if (init.method === "POST" && pathname === "/v3/qr/mpm/execute") {
    const sent = JSON.parse(String(init.body));
    if (refusesCodes) {
      const errors = [{ code: "qr_expired", detail: "The QR has expired." }];
      return Response.json({ errors }, { status: 400 });
    }
    // PayMongo answers a repeated idempotency key with the payout it already made.
    const ref = sent.metadata.heypay_reference;
    const made = [...transfers.values()].find((t) => t.ref === ref);
    const id = (made?.id as string) ?? `tr_${transfers.size + 1}`;
    if (!made) transfers.set(id, { ...sent, ref, id, currency: "PHP", status: "pending", fee: 0 });
    if (losesAnswers) return Response.json({}, { status: 502 });
    return Response.json({ data: { transfer_id: id, status: "pending" } }, { status: 201 });
  }
  const transfer = transfers.get(pathname.replace("/v2/transfers/", ""));
  if (!transfer) throw new Error(`unexpected PayMongo call: ${init.method ?? "GET"} ${pathname}`);
  return Response.json({ data: transfer });
}

/** Tells HeyPay about a transfer the way PayMongo does. */
function webhook(id: string, secret = WEBHOOK_SECRET) {
  const body = JSON.stringify({
    data: { id: "evt_1", attributes: { type: "transfer.outward.updated", data: { id } } },
  });
  const t = Math.floor(Date.now() / 1000);
  const te = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  return POST(
    new NextRequest("http://localhost/api/webhooks/paymongo", {
      method: "POST",
      headers: { "content-type": "application/json", "paymongo-signature": `t=${t},te=${te},li=` },
      body,
    }),
    { params: Promise.resolve({}) },
  );
}

/** Runs the settle jobs that are waiting, then the ones those add. A pending payout adds one each time. */
async function runQueue() {
  for (let round = 0; round < 5; round++) {
    for (const paymentId of queued.splice(0)) await processSettleJob({ data: { paymentId } });
  }
}

const PERSONAL = personalQr(PERSONAL_CODES.gcash);

/** A payment whose crypto is in the escrow, after the job that asks for its payout. */
async function payoutAsked(payee: "shop" | "personal code") {
  const { user, wallet } = await makePayer({ cachedXlm: "91.6666566" });
  const { merchant } = await makeMerchant({ accountNumber: "9988776655" });
  const payment = await db.payment.create({
    data: {
      reference: newPaymentReference(),
      payerId: user.id,
      ...(payee === "shop"
        ? { merchantId: merchant.id }
        : { qrphRaw: PERSONAL, payeeName: PERSONAL_CODES.gcash.name }),
      amountPhp: "100.00",
      quotedRate: "12.00000000",
      amountAsset: "8.3333334",
      networkFeeXlm: "0.0000100",
      stellarTxHash: "DEPOSIT",
      status: "STELLAR_CONFIRMED",
    },
  });
  await db.payment.update({
    where: { id: payment.id },
    data: { escrowJobId: escrowJobId(payment.id).toString("hex") },
  });
  escrow.getJob.mockResolvedValue({
    from: wallet.stellarPublicKey,
    amount: dec("8.3333434"),
    deadlineLedger: 100,
    status: "Held",
  });
  await processSettleJob({ data: { paymentId: payment.id } });
  const read = () => db.payment.findUniqueOrThrow({ where: { id: payment.id } });
  return { read, wallet };
}

/** A payment whose payout PayMongo has accepted. */
async function paidOut(payee: "shop" | "personal code" = "shop") {
  const { read, wallet } = await payoutAsked(payee);
  queued.length = 0;
  const { status, payoutRef } = await read();
  expect([status, payoutRef]).toEqual(["PAYOUT_SUBMITTED", "tr_1"]);
  return { read, wallet };
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn(paymongoApi));
  vi.stubEnv("PAYMONGO_WEBHOOK_SECRET", WEBHOOK_SECRET);
  vi.stubEnv("ESCROW_ENABLED", "true");
  vi.stubEnv("HEYPAY_TREASURY_SECRET_ENC", encryptSecret("STREASURY"));
  escrow.release.mockResolvedValue({ txHash: "RELEASE" });
  escrow.refund.mockResolvedValue({ txHash: "REFUND" });
  transfers.clear();
  emails.length = 0;
  refusesCodes = false;
  losesAnswers = false;
  queued.length = 0;
  await resetDb();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("a PayMongo payout, from the webhook to the escrow", () => {
  it("settles the payment and releases the escrow once the transfer succeeded", async () => {
    const { read } = await paidOut();
    transfers.get("tr_1")!.status = "succeeded";

    expect((await webhook("tr_1")).status).toBe(200);
    await runQueue();

    expect(await read()).toMatchObject({ status: "SETTLED", escrowReleaseTxHash: "RELEASE" });
    expect(escrow.release).toHaveBeenCalledTimes(1);
    expect(escrow.refund).not.toHaveBeenCalled();
  });

  it("refunds the payer from the escrow once the transfer failed", async () => {
    const { read, wallet } = await paidOut();
    Object.assign(transfers.get("tr_1")!, { status: "failed", failure_code: "closed_account" });

    await webhook("tr_1");
    await runQueue();

    expect(await read()).toMatchObject({ status: "REFUNDED", refundTxHash: "REFUND" });
    expect(escrow.refund).toHaveBeenCalledTimes(1);
    expect(escrow.release).not.toHaveBeenCalled();
    const after = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(after.cachedXlmBalance.toFixed(7)).toBe("100.0000000");
  });

  it.each([
    ["succeeded", "SETTLED", 1, 0],
    ["failed", "REFUNDED", 0, 1],
  ])("moves the money once when PayMongo repeats a %s event", async (state, end, out, back) => {
    const { read } = await paidOut();
    transfers.get("tr_1")!.status = state;

    await Promise.all([webhook("tr_1"), webhook("tr_1"), webhook("tr_1")]);
    await Promise.all(
      queued.splice(0).map((id) => processSettleJob({ data: { paymentId: id } }).catch(() => {})),
    );
    await runQueue();
    await webhook("tr_1");
    await runQueue();

    expect((await read()).status).toBe(end);
    expect(escrow.release).toHaveBeenCalledTimes(out);
    expect(escrow.refund).toHaveBeenCalledTimes(back);
  });

  it("goes by what PayMongo answers, not by what a webhook says", async () => {
    const { read } = await paidOut(); // the transfer is still pending
    await webhook("tr_1");
    await runQueue();
    expect((await read()).status).toBe("PAYOUT_SUBMITTED");
    expect(escrow.release).not.toHaveBeenCalled();
  });

  it("moves nothing for a forged event", async () => {
    const { read } = await paidOut();
    transfers.get("tr_1")!.status = "succeeded";
    expect((await webhook("tr_1", "whsk_guess")).status).toBe(401);
    expect(queued).toEqual([]);
    expect((await read()).status).toBe("PAYOUT_SUBMITTED");
  });
});

describe("a PayMongo payout to a personal code no shop owns", () => {
  beforeEach(() => vi.stubEnv("QR_PAYOUT_RAIL", "paymongo"));

  it("pays the code itself, releases the escrow and emails no shop", async () => {
    const { read } = await paidOut("personal code");
    expect(transfers.get("tr_1")).toMatchObject({ qr_string: PERSONAL, amount: 10_000 });
    transfers.get("tr_1")!.status = "succeeded";

    await webhook("tr_1");
    await runQueue();

    expect(await read()).toMatchObject({
      status: "SETTLED",
      escrowReleaseTxHash: "RELEASE",
      merchantEmailedAt: null,
    });
    expect(emails).toEqual([]);
  });

  it("emails the shop when there is one", async () => {
    const { read } = await paidOut("shop");
    transfers.get("tr_1")!.status = "succeeded";
    await webhook("tr_1");
    await runQueue();
    expect(emails).toEqual([(await read()).id]);
  });

  it("refunds the payer from the escrow once the transfer failed", async () => {
    const { read, wallet } = await paidOut("personal code");
    Object.assign(transfers.get("tr_1")!, { status: "failed", provider_error_code: "AC06" });

    await webhook("tr_1");
    await runQueue();

    expect(await read()).toMatchObject({ status: "REFUNDED", refundTxHash: "REFUND" });
    expect(escrow.refund).toHaveBeenCalledTimes(1);
    expect(escrow.release).not.toHaveBeenCalled();
    const after = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(after.cachedXlmBalance.toFixed(7)).toBe("100.0000000");
  });

  it("refunds the payer when PayMongo refuses the code, as it does an expired one", async () => {
    refusesCodes = true;
    const { read } = await payoutAsked("personal code");
    await runQueue();
    expect(await read()).toMatchObject({ status: "REFUNDED", refundTxHash: "REFUND" });
    expect(transfers.size).toBe(0);
  });

  it("still ends a payout already sent after the feature is turned off", async () => {
    const { read } = await paidOut("personal code");
    vi.stubEnv("QR_PAYOUT_RAIL", "");
    transfers.get("tr_1")!.status = "succeeded";
    await webhook("tr_1");
    await runQueue();
    expect((await read()).status).toBe("SETTLED");
  });

  it("still finds a payout whose answer was lost after the feature is turned off", async () => {
    losesAnswers = true;
    const { read } = await payoutAsked("personal code");
    expect((await read()).payoutRef).toBeNull();

    losesAnswers = false;
    vi.stubEnv("QR_PAYOUT_RAIL", "");
    transfers.get("tr_1")!.status = "succeeded";
    await runQueue();
    expect(await read()).toMatchObject({ status: "SETTLED", payoutRef: "tr_1" });
    expect(transfers.size).toBe(1);
    expect(escrow.refund).not.toHaveBeenCalled();
  });

  it("asks an admin to look at PayMongo before a payout it cannot look up is refunded", async () => {
    losesAnswers = true;
    const { read } = await payoutAsked("personal code");
    const { id } = await read();
    // Too long ago to ask again with the same idempotency key.
    const longAgo = new Date(Date.now() - 21 * 60 * 60_000);
    await db.payment.update({ where: { id }, data: { payoutRequestedAt: longAgo } });
    await runQueue();
    expect((await read()).failureReason).toMatch(/^manual_review:/);

    const { user: admin } = await makePayer();
    const answer = (checkedAtRail?: boolean) =>
      resolvePayoutManualReview(id, { outcome: "not_paid", checkedAtRail }, { id: admin.id });
    await expect(answer()).rejects.toMatchObject({
      status: 409,
      details: { reason: "payout_not_checked" },
    });
    await runQueue();
    expect(escrow.refund).not.toHaveBeenCalled();

    expect(await answer(true)).toBe("REFUND_PENDING");
    const log = await db.auditLog.findFirstOrThrow({
      where: { action: "payment.payout_manual_review_resolved", target: id },
    });
    expect(log.metadata).toMatchObject({ outcome: "not_paid", checkedAtRail: true });
  });

  it("sends nothing and refunds when the feature is turned off before the payout", async () => {
    vi.stubEnv("QR_PAYOUT_RAIL", "");
    const { read } = await payoutAsked("personal code");
    await runQueue();
    expect((await read()).status).toBe("REFUNDED");
    expect(transfers.size).toBe(0);
  });
});
