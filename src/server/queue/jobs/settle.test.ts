import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { resetDb, makePayer, makeMerchant } from "../../../../tests/helpers/db";
import { db } from "@/server/db";
import { dec } from "@/lib/money";
import { encryptSecret } from "@/server/crypto/envelope";
import { newPaymentReference } from "@/server/payments/reference";

// ---- mock externals ----
const { sendAsset, confirmTx, feeCharged } = vi.hoisted(() => ({
  sendAsset: vi.fn(),
  confirmTx: vi.fn(),
  feeCharged: vi.fn(),
}));
vi.mock("@/server/stellar/wallet", () => ({
  walletService: {
    sendAsset: (i: unknown) => sendAsset(i),
    confirmTx: (h: string) => confirmTx(h),
    feeCharged: (h: string) => feeCharged(h),
  },
}));

// One mock stands in for every escrow instance; `escrowFor` records which
// asset's instance was asked for.
const { escrow, escrowFor } = vi.hoisted(() => {
  const escrow = {
    deposit: vi.fn(),
    release: vi.fn(),
    refund: vi.fn(),
    getJob: vi.fn(),
    getFeeCharged: vi.fn(),
    getTimeout: vi.fn(),
    setTimeout: vi.fn(),
    getLatestLedger: vi.fn(),
    // The chain is up to date unless a test says otherwise.
    getLastClosedLedger: vi.fn(async () => ({ sequence: 1, closedAt: new Date() })),
  };
  type Deposit = { beforeSend: (txHash: string) => Promise<void> };
  // Like the real one, a deposit that was sent had its hash handed over first.
  const deposit = async (input: Deposit) => {
    const sent = await escrow.deposit(input).catch(async (err: { txHash?: string }) => {
      if (err.txHash) await input.beforeSend(err.txHash);
      throw err;
    });
    await input.beforeSend(sent.txHash);
    return sent;
  };
  return { escrow, escrowFor: vi.fn((_asset: string) => ({ ...escrow, deposit })) };
});
vi.mock("@/server/stellar/escrow", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/stellar/escrow")>()),
  escrowFor: (asset: string) => escrowFor(asset),
}));

const { getDepositAddress, createPayout, getPayoutStatus, cancelPayout, fastSettleEnabled } =
  vi.hoisted(() => ({
    getDepositAddress: vi.fn(),
    createPayout: vi.fn(),
    getPayoutStatus: vi.fn(),
    cancelPayout: vi.fn(),
    fastSettleEnabled: vi.fn(() => false),
  }));
const { createQrPayout, qrStatus } = vi.hoisted(() => ({
  createQrPayout: vi.fn(),
  qrStatus: vi.fn(),
}));
vi.mock("@/server/rails/mock", () => ({
  mockQrRail: {
    createQrPayout: (i: unknown) => createQrPayout(i),
    getPayoutStatus: (r: string) => qrStatus(r),
    cancelPayout: (r: string) => qrStatus(r),
  },
}));

vi.mock("@/server/rails", () => ({
  fastSettleEnabled: () => fastSettleEnabled(),
  rail: {
    supportsAsset: () => true,
    getDepositAddress: (a: string) => getDepositAddress(a),
    createPayout: (i: unknown) => createPayout(i),
    getPayoutStatus: (r: string) => getPayoutStatus(r),
    cancelPayout: (r: string) => cancelPayout(r),
  },
}));

// enqueueSettle is a no-op in tests; we drive steps manually.
const { enqueueSettle } = vi.hoisted(() => ({
  enqueueSettle: vi.fn(async (_id: string, _opts?: { delayMs?: number }) => {}),
}));
vi.mock("@/server/queue/queues", () => ({
  QUEUE_NAMES: { settle: "settle", depositPoll: "deposit-poll", reconcile: "reconcile" },
  enqueueSettle,
}));

const TREASURY = "GHEYPAYTREASURYXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX";
const TREASURY_SECRET = "STREASURYSECRETXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX";

import { PayoutNotFoundError } from "@/server/rails/provider";
import { resolveUnreadFees } from "@/server/wallet/unread-fees";
import { processSettleJob } from "./settle";
import {
  escrowJobId,
  EscrowContractError,
  EscrowNotSentError,
  EscrowTxFailedError,
} from "@/server/stellar/escrow";
import { bankRefusedPayout } from "@/lib/payment-status";
import { applyTransition, isTerminal } from "@/server/payments/state-machine";

async function makeAuthorized(merchantOpts?: { payoutEmail?: string | null }) {
  // reservedXlm already includes amountAsset + fee, set at confirm time.
  const { user, wallet } = await makePayer({ cachedXlm: "100.0000000", reservedXlm: "8.3333434" });
  const { merchant } = await makeMerchant({ accountNumber: "9988776655", ...merchantOpts });
  const payment = await db.payment.create({
    data: {
      reference: newPaymentReference(),
      payerId: user.id,
      merchantId: merchant.id,
      amountPhp: "100.00",
      quotedRate: "12.00000000",
      amountAsset: "8.3333334",
      networkFeeXlm: "0.0000100",
      status: "AUTHORIZED",
    },
  });
  return { user, wallet, merchant, payment };
}

/** USDC-funded payment: the USDC leg is held on WalletBalance, the fee on XLM. */
async function makeAuthorizedUsdc() {
  const { user, wallet } = await makePayer({
    cachedXlm: "10.0000000",
    reservedXlm: "0.0000100",
    assets: { USDC: { cached: "50.0000000", reserved: "1.6039000" } },
  });
  const { merchant } = await makeMerchant({ accountNumber: "9988776655" });
  const payment = await db.payment.create({
    data: {
      reference: newPaymentReference(),
      payerId: user.id,
      merchantId: merchant.id,
      asset: "USDC",
      amountPhp: "100.00",
      quotedRate: "62.34000000",
      amountAsset: "1.6039000",
      networkFeeXlm: "0.0000100",
      status: "AUTHORIZED",
    },
  });
  return { user, wallet, merchant, payment };
}

async function drive(paymentId: string) {
  for (let i = 0; i < 12; i++) {
    const p = await db.payment.findUniqueOrThrow({ where: { id: paymentId } });
    if (isTerminal(p.status)) break;
    await processSettleJob({ data: { paymentId } });
  }
  return db.payment.findUniqueOrThrow({ where: { id: paymentId } });
}

function mockHappyRail() {
  confirmTx.mockResolvedValue(true);
  getDepositAddress.mockResolvedValue({ address: TREASURY, memo: null });
  createPayout.mockResolvedValue({ payoutRef: "disb-1" });
  getPayoutStatus.mockResolvedValue({ state: "SETTLED", netPhp: dec("100") });
}

beforeEach(() => {
  vi.clearAllMocks();
  fastSettleEnabled.mockReturnValue(false);
  process.env.HEYPAY_TREASURY_SECRET_ENC = encryptSecret(TREASURY_SECRET);
  process.env.QR_PAYOUT_RAIL = "mock";
  return resetDb();
});
afterEach(() => {
  delete process.env.HEYPAY_TREASURY_SECRET_ENC;
  delete process.env.QR_PAYOUT_RAIL;
  delete process.env.ESCROW_ENABLED;
  delete process.env.ESCROW_TIMEOUT_LEDGERS;
});

describe("processSettleJob — happy path", () => {
  it("sends the crypto to the treasury, pays the merchant via the rail, and settles", async () => {
    sendAsset.mockResolvedValue({ txHash: "STELLARHASH1" });
    mockHappyRail();

    const { wallet, payment } = await makeAuthorized();
    const final = await drive(payment.id);

    expect(final.status).toBe("SETTLED");
    expect(final.stellarTxHash).toBe("STELLARHASH1");
    expect(final.payoutRef).toBe("disb-1");
    expect(final.netSettledPhp?.toFixed(2)).toBe("100.00");
    expect(final.settledAt).not.toBeNull();

    const sent = sendAsset.mock.calls[0]![0];
    expect(sent).toMatchObject({ destination: TREASURY, asset: "XLM", memo: payment.reference });

    const payout = createPayout.mock.calls[0]![0];
    expect(payout.ref).toBe(payment.reference);
    expect(payout.phpAmount.toFixed(2)).toBe("100.00");
    // bank account decrypted to plaintext for the rail call
    expect(payout.bank).toEqual({
      bankCode: "BPI",
      accountName: "Test Store Inc",
      accountNumber: "9988776655",
    });
    // Xendit's receipt goes to the merchant's payout email
    expect(payout.receiptEmail).toBe("store@example.com");

    const debits = await db.walletTransaction.findMany({
      where: { walletId: wallet.id, type: "PAYMENT_DEBIT" },
    });
    expect(debits).toHaveLength(1);
    expect(debits[0]!.amount.toFixed(7)).toBe("-8.3333434");
    const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(w.reservedXlm.toFixed(7)).toBe("0.0000000"); // reservation released
    expect(w.cachedXlmBalance.toFixed(7)).toBe("91.6666566"); // 100 - 8.3333434
  });

  it("sends USDC to the treasury as USDC — no conversion", async () => {
    sendAsset.mockResolvedValue({ txHash: "USDCHASH1" });
    mockHappyRail();

    const { payment } = await makeAuthorizedUsdc();
    const final = await drive(payment.id);

    expect(final.status).toBe("SETTLED");
    expect(getDepositAddress).toHaveBeenCalledWith("USDC");
    const sent = sendAsset.mock.calls[0]![0];
    expect(sent.asset).toBe("USDC");
    expect(sent.destination).toBe(TREASURY);
    expect(sent.amount.toFixed(7)).toBe("1.6039000"); // the XLM fee is not part of it
  });

  it("does not create a second payout when the step re-runs with a payout already recorded", async () => {
    sendAsset.mockResolvedValue({ txHash: "STELLARHASH-R" });
    mockHappyRail();
    getPayoutStatus.mockResolvedValue({ state: "PENDING" });

    const { payment } = await makeAuthorized();
    await drive(payment.id); // stops at PAYOUT_SUBMITTED
    await db.payment.update({ where: { id: payment.id }, data: { status: "STELLAR_CONFIRMED" } });
    await processSettleJob({ data: { paymentId: payment.id } });

    expect(createPayout).toHaveBeenCalledTimes(1);
  });
});

describe("processSettleJob — payout still pending at Xendit", () => {
  it("waits in PAYOUT_SUBMITTED without re-queueing itself, then settles on the next nudge", async () => {
    sendAsset.mockResolvedValue({ txHash: "STELLARHASH-P" });
    mockHappyRail();
    getPayoutStatus.mockResolvedValue({ state: "PENDING" });

    const { payment } = await makeAuthorized();
    let p = await drive(payment.id);
    expect(p.status).toBe("PAYOUT_SUBMITTED");

    enqueueSettle.mockClear();
    await processSettleJob({ data: { paymentId: payment.id } });
    p = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("PAYOUT_SUBMITTED");
    // No tight loop against Xendit: only a delayed re-check is scheduled.
    expect(enqueueSettle).toHaveBeenCalledOnce();
    expect(enqueueSettle).toHaveBeenCalledWith(payment.id, { delayMs: 30_000 });

    // The Xendit webhook (or reconcile) nudges it once the payout succeeds.
    getPayoutStatus.mockResolvedValue({ state: "SETTLED", netPhp: dec("100") });
    await processSettleJob({ data: { paymentId: payment.id } });
    p = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("SETTLED");
  });
});

describe("processSettleJob — fast settle (Xendit test key)", () => {
  const OUTCOME = "payment.fast_settle_outcome";

  /** Drives a payment to SETTLED while Xendit still reports the payout as accepted. */
  async function fastSettle() {
    fastSettleEnabled.mockReturnValue(true);
    sendAsset.mockResolvedValue({ txHash: `STELLARHASH-F${Math.random()}` });
    mockHappyRail();
    getPayoutStatus.mockResolvedValue({ state: "PENDING", railStatus: "ACCEPTED" });
    const { payment } = await makeAuthorized();
    const settled = await drive(payment.id);
    return { payment, settled };
  }

  it("settles as soon as Xendit accepts the payout, and schedules a check of the real result", async () => {
    const { payment, settled } = await fastSettle();

    expect(settled.status).toBe("SETTLED");
    expect(settled.netSettledPhp?.toFixed(2)).toBe("100.00");
    expect(settled.settledAt).not.toBeNull();
    const event = await db.paymentEvent.findFirstOrThrow({
      where: { paymentId: payment.id, toStatus: "SETTLED" },
    });
    expect(event.detail).toMatchObject({ fastSettle: true, railStatus: "ACCEPTED" });
    expect(enqueueSettle).toHaveBeenLastCalledWith(payment.id, { delayMs: 30_000 });
  });

  it("keeps checking while Xendit is still pending", async () => {
    const { payment } = await fastSettle();

    enqueueSettle.mockClear();
    await processSettleJob({ data: { paymentId: payment.id } });

    expect(enqueueSettle).toHaveBeenCalledOnce();
    expect(enqueueSettle).toHaveBeenCalledWith(payment.id, { delayMs: 30_000 });
    expect(await db.auditLog.count({ where: { action: OUTCOME } })).toBe(0);
  });

  it("records Xendit's real answer once, however many nudges arrive", async () => {
    const { payment } = await fastSettle();

    getPayoutStatus.mockClear();
    getPayoutStatus.mockResolvedValue({
      state: "SETTLED",
      railStatus: "SUCCEEDED",
      netPhp: dec("100"),
    });
    await processSettleJob({ data: { paymentId: payment.id } }); // delayed check
    await processSettleJob({ data: { paymentId: payment.id } }); // Xendit webhook

    const outcomes = await db.auditLog.findMany({ where: { action: OUTCOME, target: payment.id } });
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]!.metadata).toMatchObject({ railState: "SETTLED", railStatus: "SUCCEEDED" });
    expect(getPayoutStatus).toHaveBeenCalledOnce();
  });

  it("reports a payout that failed afterwards, without reopening or refunding the payment", async () => {
    const { payment } = await fastSettle();

    getPayoutStatus.mockResolvedValue({
      state: "FAILED",
      railStatus: "FAILED",
      failureCode: "REJECTED_BY_CHANNEL",
    });
    await processSettleJob({ data: { paymentId: payment.id } });

    const p = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("SETTLED");
    const outcome = await db.auditLog.findFirstOrThrow({
      where: { action: OUTCOME, target: payment.id },
    });
    expect(outcome.metadata).toMatchObject({
      railState: "FAILED",
      failureCode: "REJECTED_BY_CHANNEL",
    });
    expect(sendAsset).toHaveBeenCalledOnce(); // the payment itself; no refund was sent
  });

  it("stops checking and reports a payout Xendit never finishes", async () => {
    const { payment } = await fastSettle();
    await db.paymentEvent.updateMany({
      where: { paymentId: payment.id, toStatus: "SETTLED" },
      data: { createdAt: new Date(Date.now() - 31 * 60_000) },
    });

    enqueueSettle.mockClear();
    await processSettleJob({ data: { paymentId: payment.id } });

    expect(enqueueSettle).not.toHaveBeenCalled();
    const outcome = await db.auditLog.findFirstOrThrow({
      where: { action: OUTCOME, target: payment.id },
    });
    expect(outcome.metadata).toMatchObject({ railState: "PENDING" });
  });

  it("never re-checks a payment that settled on Xendit's own confirmation", async () => {
    sendAsset.mockResolvedValue({ txHash: "STELLARHASH-N" });
    mockHappyRail();
    const { payment } = await makeAuthorized();
    await drive(payment.id);

    getPayoutStatus.mockClear();
    await processSettleJob({ data: { paymentId: payment.id } });

    expect(getPayoutStatus).not.toHaveBeenCalled();
  });
});

describe("processSettleJob — QR Ph code no merchant owns", () => {
  const qr = "000201QRCODE";

  async function makeQrPayment() {
    const { user } = await makePayer({ cachedXlm: "20.0000000", reservedXlm: "8.3333434" });
    return db.payment.create({
      data: {
        reference: newPaymentReference(),
        payerId: user.id,
        qrphRaw: qr,
        payeeName: "JU** D.",
        amountPhp: "100.00",
        quotedRate: "12.00000000",
        amountAsset: "8.3333334",
        networkFeeXlm: "0.0000100",
        status: "AUTHORIZED",
      },
    });
  }

  beforeEach(() => {
    sendAsset.mockResolvedValue({ txHash: "STELLARHASHQR" });
    confirmTx.mockResolvedValue(true);
    getDepositAddress.mockResolvedValue({ address: TREASURY, memo: null });
    createQrPayout.mockResolvedValue({ payoutRef: "tr_1" });
  });

  it("pays the code itself and settles on the QR rail's answer", async () => {
    qrStatus.mockResolvedValue({ state: "SETTLED", netPhp: dec("100"), feePhp: dec("10") });
    const payment = await makeQrPayment();
    const final = await drive(payment.id);

    expect(final.status).toBe("SETTLED");
    expect(final.payoutRef).toBe("tr_1");
    expect(final.netSettledPhp?.toFixed(2)).toBe("100.00");
    expect(createPayout).not.toHaveBeenCalled();
    expect(getPayoutStatus).not.toHaveBeenCalled();
    expect(createQrPayout.mock.calls[0]![0]).toMatchObject({
      ref: payment.reference,
      qrString: qr,
    });
  });

  it("does not settle a QR payout on acceptance, even with fast settle on", async () => {
    fastSettleEnabled.mockReturnValue(true);
    qrStatus.mockResolvedValue({ state: "PENDING", railStatus: "pending" });
    const payment = await makeQrPayment();
    const final = await drive(payment.id);
    expect(final.status).toBe("PAYOUT_SUBMITTED");
    expect(final.settledAt).toBeNull();
  });

  it("refunds the payer when the QR payout fails", async () => {
    qrStatus.mockResolvedValue({ state: "FAILED", failureCode: "account_not_found" });
    const payment = await makeQrPayment();
    const final = await drive(payment.id);
    expect(final.status).toBe("REFUNDED");
    expect(final.failureReason).toContain("account_not_found");
  });
});

describe("processSettleJob — Stellar leg fails", () => {
  it("FAILED, reservation released, no debit and no payout when the tx never lands", async () => {
    sendAsset.mockResolvedValue({ txHash: "STELLARHASH2" });
    getDepositAddress.mockResolvedValue({ address: TREASURY, memo: null });
    confirmTx.mockResolvedValue(false); // tx never landed → funds never left

    const { wallet, payment } = await makeAuthorized();
    const final = await drive(payment.id);

    expect(final.status).toBe("FAILED");
    expect(final.failureReason).toMatch(/stellar/i);
    expect(
      await db.walletTransaction.count({ where: { walletId: wallet.id, type: "PAYMENT_DEBIT" } }),
    ).toBe(0);
    const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(w.reservedXlm.toFixed(7)).toBe("0.0000000");
    expect(createPayout).not.toHaveBeenCalled();
  });
});

describe("processSettleJob — payout fails → on-chain refund from the treasury", () => {
  function failingPayout(paymentTx: string, refundTx: string) {
    sendAsset.mockImplementation(async (i: { destination: string }) => ({
      txHash: i.destination === TREASURY ? paymentTx : refundTx,
    }));
    mockHappyRail();
    getPayoutStatus.mockResolvedValue({ state: "FAILED", failureCode: "INVALID_DESTINATION" });
  }

  it("sends the crypto back from the treasury and credits the payer once", async () => {
    failingPayout("PAYHASH3", "REFUNDHASH3");

    const { wallet, payment } = await makeAuthorized();
    const final = await drive(payment.id);

    expect(final.status).toBe("REFUNDED");
    expect(final.failureReason).toMatch(/INVALID_DESTINATION/);
    expect(final.refundTxHash).toBe("REFUNDHASH3");

    const refund = sendAsset.mock.calls[1]![0];
    expect(refund.destination).toBe(wallet.stellarPublicKey);
    expect(refund.asset).toBe("XLM");
    expect(refund.amount.toFixed(7)).toBe("8.3333434"); // what reached the treasury
    expect(refund.memo).toBe(`refund ${payment.reference}`);
    // signed with the treasury key, not the payer's
    expect(refund.encryptedSecret).toBe(process.env.HEYPAY_TREASURY_SECRET_ENC);

    const credits = await db.walletTransaction.findMany({
      where: { walletId: wallet.id, type: "REFUND_CREDIT" },
    });
    expect(credits).toHaveLength(1);
    expect(credits[0]!.amount.toFixed(7)).toBe("8.3333434");
    expect(credits[0]!.stellarTxHash).toBe("REFUNDHASH3");
    expect(await db.auditLog.count({ where: { action: "payment.refunded" } })).toBe(1);

    const toStatuses = (
      await db.paymentEvent.findMany({
        where: { paymentId: payment.id },
        orderBy: { createdAt: "asc" },
      })
    ).map((e) => e.toStatus);
    expect(toStatuses).toContain("REFUND_PENDING");
    expect(toStatuses).toContain("REFUNDED");
  });

  it("refunds USDC — not XLM — and does not return the spent network fee", async () => {
    failingPayout("USDCPAY", "USDCREFUND");

    const { wallet, payment } = await makeAuthorizedUsdc();
    const final = await drive(payment.id);

    expect(final.status).toBe("REFUNDED");
    const refund = sendAsset.mock.calls[1]![0];
    expect(refund.asset).toBe("USDC");
    expect(refund.amount.toFixed(7)).toBe("1.6039000");
    const usdc = await db.walletBalance.findUniqueOrThrow({
      where: { walletId_asset: { walletId: wallet.id, asset: "USDC" } },
    });
    expect(usdc.cached.toFixed(7)).toBe("50.0000000"); // debited then refunded
    const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(w.cachedXlmBalance.toFixed(7)).toBe("9.9999900"); // fee stays spent
  });

  it("does not credit twice when the deposit poller already recorded the refund", async () => {
    failingPayout("PAYHASH4", "REFUNDHASH4");
    const { wallet, payment } = await makeAuthorized();

    // Drive to REFUND_PENDING, then let the "poller" see the incoming refund first.
    confirmTx.mockImplementation(async (h: string) => {
      if (h === "REFUNDHASH4") {
        await db.$transaction(async (tx) => {
          const w = await tx.custodialWallet.update({
            where: { id: wallet.id },
            data: { cachedXlmBalance: { increment: "8.3333434" } },
          });
          await tx.walletTransaction.create({
            data: {
              walletId: wallet.id,
              type: "PREFUND_DEPOSIT",
              asset: "XLM",
              amount: "8.3333434",
              balanceAfter: w.cachedXlmBalance.toFixed(7),
              stellarTxHash: "REFUNDHASH4",
            },
          });
        });
      }
      return true;
    });

    const final = await drive(payment.id);
    expect(final.status).toBe("REFUNDED");

    const entries = await db.walletTransaction.findMany({
      where: { walletId: wallet.id, stellarTxHash: "REFUNDHASH4" },
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]!.type).toBe("REFUND_CREDIT"); // relabelled, not duplicated
    const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(w.cachedXlmBalance.toFixed(7)).toBe("100.0000000"); // 100 - 8.33 + 8.33
  });

  it("never re-sends a refund whose earlier send is unaccounted for", async () => {
    const { payment } = await makeAuthorized();
    await db.payment.update({
      where: { id: payment.id },
      data: { status: "REFUND_PENDING", refundSubmittedAt: new Date() },
    });

    await processSettleJob({ data: { paymentId: payment.id } });

    const p = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("REFUND_PENDING"); // still owed, not FAILED
    expect(p.failureReason).toMatch(/may already have been sent/);
    expect(sendAsset).not.toHaveBeenCalled();
    expect(await db.auditLog.count({ where: { action: "payment.refund_unverified" } })).toBe(1);
  });

  it("stays REFUND_PENDING — never FAILED — when the treasury key is missing", async () => {
    delete process.env.HEYPAY_TREASURY_SECRET_ENC;
    const { payment } = await makeAuthorized();
    await db.payment.update({ where: { id: payment.id }, data: { status: "REFUND_PENDING" } });

    await processSettleJob({ data: { paymentId: payment.id } });

    const p = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("REFUND_PENDING");
    expect(p.failureReason).toMatch(/HEYPAY_TREASURY_SECRET_ENC/);
    expect(p.refundSubmittedAt).toBeNull(); // nothing was attempted
    expect(sendAsset).not.toHaveBeenCalled();
  });

  it("never sends a second refund while one is already being sent", async () => {
    const { payment } = await makeAuthorized();
    await db.payment.update({ where: { id: payment.id }, data: { status: "REFUND_PENDING" } });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    sendAsset.mockImplementation(async () => {
      await gate; // hold the first send open while the second job runs
      return { txHash: "REFUNDHASH-RACE" };
    });
    confirmTx.mockResolvedValue(true);

    const first = processSettleJob({ data: { paymentId: payment.id } });
    await vi.waitFor(() => expect(sendAsset).toHaveBeenCalledTimes(1));
    // The racing job waits on the payment lock until the first job finishes.
    const second = processSettleJob({ data: { paymentId: payment.id } });
    release();
    await Promise.all([first, second]);

    expect(sendAsset).toHaveBeenCalledTimes(1);
    const p = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("REFUNDED");
  });

  it("allows a retry after Horizon rejects the refund outright", async () => {
    const { payment } = await makeAuthorized();
    await db.payment.update({ where: { id: payment.id }, data: { status: "REFUND_PENDING" } });
    const rejected = Object.assign(new Error("tx_insufficient_balance"), {
      name: "StellarSubmitError",
    });
    sendAsset.mockRejectedValueOnce(rejected).mockResolvedValueOnce({ txHash: "REFUNDHASH5" });
    confirmTx.mockResolvedValue(true);

    await processSettleJob({ data: { paymentId: payment.id } });
    let p = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("REFUND_PENDING");
    expect(p.refundSubmittedAt).toBeNull(); // nothing moved, so the marker is cleared

    await processSettleJob({ data: { paymentId: payment.id } });
    p = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("REFUNDED");
    expect(sendAsset).toHaveBeenCalledTimes(2);
  });
});

describe("processSettleJob — escrow off", () => {
  it("pays the treasury directly and never touches the escrow", async () => {
    sendAsset.mockResolvedValue({ txHash: "STELLARHASH-OFF" });
    mockHappyRail();

    const { payment } = await makeAuthorized();
    const final = await drive(payment.id);

    expect(final.status).toBe("SETTLED");
    expect(final.escrowJobId).toBeNull();
    expect(escrow.deposit).not.toHaveBeenCalled();
    expect(escrow.release).not.toHaveBeenCalled();
  });
});

describe("processSettleJob — escrow on (ESCROW_ENABLED)", () => {
  beforeEach(() => {
    process.env.ESCROW_ENABLED = "true";
    for (const fn of Object.values(escrow)) fn.mockReset();
    escrow.getFeeCharged.mockResolvedValue(null);
    // The escrow holds the payment with time left, unless a test says otherwise.
    escrow.getJob.mockResolvedValue(held("GANYPAYER"));
    escrow.getLatestLedger.mockResolvedValue(50);
  });

  const held = (from: string, status = "Held") => ({
    from,
    amount: dec("8.3333434"),
    deadlineLedger: 100,
    status,
  });

  it("deposits into the escrow, releases it after the payout, and settles", async () => {
    escrow.deposit.mockResolvedValue({ txHash: "DEPOSITHASH1" });
    escrow.release.mockResolvedValue({ txHash: "RELEASEHASH1" });
    mockHappyRail();

    const { wallet, payment } = await makeAuthorized();
    const final = await drive(payment.id);

    expect(final.status).toBe("SETTLED");
    expect(final.escrowJobId).toBe(escrowJobId(payment.id).toString("hex"));
    expect(final.stellarTxHash).toBe("DEPOSITHASH1");
    expect(final.escrowReleaseTxHash).toBe("RELEASEHASH1");
    expect(sendAsset).not.toHaveBeenCalled(); // nothing goes straight to the treasury

    const dep = escrow.deposit.mock.calls[0]![0];
    expect(dep.jobId.equals(escrowJobId(payment.id))).toBe(true);
    expect(dep.encryptedSecret).toBe(wallet.encryptedSecret); // signed by the payer
    expect(dep.amount.toFixed(7)).toBe("8.3333434");
    expect(confirmTx).toHaveBeenCalledWith("DEPOSITHASH1");
    expect(escrow.release.mock.calls[0]![0].equals(escrowJobId(payment.id))).toBe(true);

    const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(w.cachedXlmBalance.toFixed(7)).toBe("91.6666566");
    expect(w.reservedXlm.toFixed(7)).toBe("0.0000000");
  });

  it("debits the deposit's real Soroban fee from the payer's XLM, once", async () => {
    escrow.deposit.mockResolvedValue({ txHash: "DEPOSITHASH-FEE" });
    escrow.release.mockResolvedValue({ txHash: "RELEASEHASH-FEE" });
    escrow.getFeeCharged.mockResolvedValue(dec("0.1060597"));
    mockHappyRail();

    const { wallet, payment } = await makeAuthorized();
    const final = await drive(payment.id);
    // A rerun after settling must not debit the fee a second time.
    await processSettleJob({ data: { paymentId: payment.id } });

    expect(final.status).toBe("SETTLED");
    expect(escrow.getFeeCharged).toHaveBeenCalledTimes(1);
    expect(escrow.getFeeCharged).toHaveBeenCalledWith("DEPOSITHASH-FEE");
    const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    // 100 - 8.3333434 (amount + base fee) - 0.1060597 (Soroban fee)
    expect(w.cachedXlmBalance.toFixed(7)).toBe("91.5605969");
    expect(w.reservedXlm.toFixed(7)).toBe("0.0000000");
    const fees = await db.walletTransaction.findMany({
      where: { paymentId: payment.id, memo: { endsWith: "escrow network fee" } },
    });
    expect(fees).toHaveLength(1);
    expect(fees[0]!.amount.toFixed(7)).toBe("-0.1060597");
    expect(fees[0]!.stellarTxHash).toBeNull();
  });

  it("sets the contract's self-refund window from ESCROW_TIMEOUT_LEDGERS before depositing", async () => {
    process.env.ESCROW_TIMEOUT_LEDGERS = "12";
    escrow.getTimeout.mockResolvedValue(17_280);
    escrow.setTimeout.mockResolvedValue({ txHash: "TIMEOUTHASH1" });
    escrow.deposit.mockResolvedValue({ txHash: "DEPOSITHASH-T1" });
    escrow.release.mockResolvedValue({ txHash: "RELEASEHASH-T1" });
    mockHappyRail();

    const { payment } = await makeAuthorized();
    const final = await drive(payment.id);

    expect(final.status).toBe("SETTLED");
    expect(escrow.setTimeout).toHaveBeenCalledTimes(1);
    expect(escrow.setTimeout).toHaveBeenCalledWith(12);
    expect(escrow.setTimeout.mock.invocationCallOrder[0]!).toBeLessThan(
      escrow.deposit.mock.invocationCallOrder[0]!,
    );
  });

  it("never asks the contract for its window when ESCROW_TIMEOUT_LEDGERS is unset", async () => {
    escrow.deposit.mockResolvedValue({ txHash: "DEPOSITHASH-T2" });
    escrow.release.mockResolvedValue({ txHash: "RELEASEHASH-T2" });
    mockHappyRail();

    const { payment } = await makeAuthorized();
    const final = await drive(payment.id);

    expect(final.status).toBe("SETTLED");
    expect(escrow.getTimeout).not.toHaveBeenCalled();
    expect(escrow.setTimeout).not.toHaveBeenCalled();
  });

  it("leaves the window alone when it already matches", async () => {
    process.env.ESCROW_TIMEOUT_LEDGERS = "12";
    escrow.getTimeout.mockResolvedValue(12);
    escrow.deposit.mockResolvedValue({ txHash: "DEPOSITHASH-T3" });
    escrow.release.mockResolvedValue({ txHash: "RELEASEHASH-T3" });
    mockHappyRail();

    const { payment } = await makeAuthorized();
    const final = await drive(payment.id);

    expect(final.status).toBe("SETTLED");
    expect(escrow.setTimeout).not.toHaveBeenCalled();
  });

  it("deposits when another job set the window at the same moment", async () => {
    process.env.ESCROW_TIMEOUT_LEDGERS = "12";
    escrow.getTimeout.mockResolvedValueOnce(17_280).mockResolvedValue(12);
    escrow.setTimeout.mockRejectedValue(new Error("txBadSeq"));
    escrow.deposit.mockResolvedValue({ txHash: "DEPOSITHASH-T4" });
    escrow.release.mockResolvedValue({ txHash: "RELEASEHASH-T4" });
    mockHappyRail();

    const { payment } = await makeAuthorized();
    const final = await drive(payment.id);

    expect(final.status).toBe("SETTLED");
    expect(escrow.deposit).toHaveBeenCalledTimes(1);
  });

  it("FAILs before depositing when the window cannot be set", async () => {
    process.env.ESCROW_TIMEOUT_LEDGERS = "12";
    escrow.getTimeout.mockResolvedValue(17_280);
    escrow.setTimeout.mockRejectedValue(new Error("rpc down"));

    const { wallet, payment } = await makeAuthorized();
    const final = await drive(payment.id);

    expect(final.status).toBe("FAILED");
    expect(escrow.deposit).not.toHaveBeenCalled();
    const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(w.reservedXlm.toFixed(7)).toBe("0.0000000");
  });

  it("takes the deposit's fee off later, once, when it could not be read at first", async () => {
    escrow.deposit.mockResolvedValue({ txHash: "DEPOSITHASH-LATE" });
    escrow.release.mockResolvedValue({ txHash: "RELEASEHASH-LATE" });
    escrow.getFeeCharged.mockResolvedValue(null);
    mockHappyRail();
    const { wallet, payment } = await makeAuthorized();
    expect((await drive(payment.id)).status).toBe("SETTLED");

    // Still not known: nothing is taken, and it is asked for again.
    feeCharged.mockResolvedValue(null);
    expect(await resolveUnreadFees()).toEqual({ checked: 1, resolved: 0 });
    feeCharged.mockResolvedValue(dec("0.1060597"));
    const runs = await Promise.all([resolveUnreadFees(), resolveUnreadFees()]);
    expect(runs[0].resolved + runs[1].resolved).toBe(1);
    expect(await resolveUnreadFees()).toEqual({ checked: 0, resolved: 0 });

    expect(feeCharged).toHaveBeenLastCalledWith("DEPOSITHASH-LATE");
    const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(w.cachedXlmBalance.toFixed(7)).toBe("91.5605969"); // as when it is read at once
    const fees = await db.walletTransaction.findMany({
      where: { paymentId: payment.id, memo: `${payment.reference} escrow network fee` },
    });
    expect(fees.map((f) => f.amount.toFixed(7))).toEqual(["-0.1060597"]);
  });

  it("takes off only what is left of a USDC deposit's fee read later", async () => {
    escrow.deposit.mockResolvedValue({ txHash: "USDCDEPOSIT-LATE" });
    escrow.release.mockResolvedValue({ txHash: "USDCRELEASE-LATE" });
    escrow.getFeeCharged.mockRejectedValue(new Error("rpc down"));
    mockHappyRail();
    const { wallet, payment } = await makeAuthorizedUsdc();
    await drive(payment.id);

    feeCharged.mockResolvedValue(dec("0.1060597"));
    await resolveUnreadFees();

    const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(w.cachedXlmBalance.toFixed(7)).toBe("9.8939403");
  });

  it("takes the fee of a deposit a ledger took and failed", async () => {
    escrow.deposit.mockRejectedValue(new EscrowTxFailedError("deposit", "FAILEDHASH", "FAILED"));
    feeCharged.mockResolvedValue(dec("0.0500000"));
    const { wallet, payment } = await makeAuthorized();
    expect((await drive(payment.id)).status).toBe("FAILED");
    await resolveUnreadFees();
    const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(w.cachedXlmBalance.toFixed(7)).toBe("99.9500000");
    expect(w.reservedXlm.toFixed(7)).toBe("0.0000000");
  });

  it("still settles when the deposit's fee cannot be read", async () => {
    escrow.deposit.mockResolvedValue({ txHash: "DEPOSITHASH-NOFEE" });
    escrow.release.mockResolvedValue({ txHash: "RELEASEHASH-NOFEE" });
    escrow.getFeeCharged.mockRejectedValue(new Error("rpc down"));
    mockHappyRail();

    const { wallet, payment } = await makeAuthorized();
    const final = await drive(payment.id);

    // The crypto is in the escrow, so the payment must not fail over the fee.
    expect(final.status).toBe("SETTLED");
    const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(w.cachedXlmBalance.toFixed(7)).toBe("91.6666566");
  });

  it("asks the XLM escrow instance for an XLM payment", async () => {
    escrow.deposit.mockResolvedValue({ txHash: "DEPOSITHASH-A" });
    escrow.release.mockResolvedValue({ txHash: "RELEASEHASH-A" });
    mockHappyRail();

    const { payment } = await makeAuthorized();
    await drive(payment.id);

    expect(escrowFor).toHaveBeenCalled();
    expect(escrowFor.mock.calls.every(([asset]) => asset === "XLM")).toBe(true);
  });

  it("holds a USDC payment in the USDC escrow from deposit to release", async () => {
    escrow.deposit.mockResolvedValue({ txHash: "USDCDEPOSIT1" });
    escrow.release.mockResolvedValue({ txHash: "USDCRELEASE1" });
    mockHappyRail();

    const { wallet, payment } = await makeAuthorizedUsdc();
    const final = await drive(payment.id);

    expect(final.status).toBe("SETTLED");
    expect(final.escrowJobId).toBe(escrowJobId(payment.id).toString("hex"));
    expect(final.stellarTxHash).toBe("USDCDEPOSIT1");
    expect(final.escrowReleaseTxHash).toBe("USDCRELEASE1");
    expect(sendAsset).not.toHaveBeenCalled(); // nothing goes straight to the treasury
    // Every contract call went to the USDC instance, never the XLM one.
    expect(escrowFor).toHaveBeenCalled();
    expect(escrowFor.mock.calls.every(([asset]) => asset === "USDC")).toBe(true);

    const dep = escrow.deposit.mock.calls[0]![0];
    expect(dep.encryptedSecret).toBe(wallet.encryptedSecret); // signed by the payer
    // The USDC amount alone: the network fee is XLM and cannot be held in USDC.
    expect(dep.amount.toFixed(7)).toBe("1.6039000");
    expect(escrow.release.mock.calls[0]![0].equals(escrowJobId(payment.id))).toBe(true);

    const usdc = await db.walletBalance.findUniqueOrThrow({
      where: { walletId_asset: { walletId: wallet.id, asset: "USDC" } },
    });
    expect(usdc.cached.toFixed(7)).toBe("48.3961000");
    expect(usdc.reserved.toFixed(7)).toBe("0.0000000");
  });

  it("charges a USDC deposit's fees to XLM, adding up to what the chain took", async () => {
    escrow.deposit.mockResolvedValue({ txHash: "USDCDEPOSIT-FEE" });
    escrow.release.mockResolvedValue({ txHash: "USDCRELEASE-FEE" });
    escrow.getFeeCharged.mockResolvedValue(dec("0.1060597"));
    mockHappyRail();

    const { wallet, payment } = await makeAuthorizedUsdc();
    const final = await drive(payment.id);

    expect(final.status).toBe("SETTLED");
    const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    // 10 - 0.1060597: the deposit's fee includes the base fee, it is not on top.
    expect(w.cachedXlmBalance.toFixed(7)).toBe("9.8939403");
    expect(w.reservedXlm.toFixed(7)).toBe("0.0000000");
    const xlmDebits = await db.walletTransaction.findMany({
      where: { paymentId: payment.id, asset: "XLM" },
    });
    expect(
      xlmDebits
        .map((t) => `${t.memo?.replace(payment.reference, "")}:${t.amount.toFixed(7)}`)
        .sort(),
    ).toEqual([" escrow network fee:-0.1060497", " network fee:-0.0000100"]);
    // The USDC leg is the amount and nothing else.
    const usdc = await db.walletBalance.findUniqueOrThrow({
      where: { walletId_asset: { walletId: wallet.id, asset: "USDC" } },
    });
    expect(usdc.cached.toFixed(7)).toBe("48.3961000");
  });

  it("debits only the base fee for a USDC deposit whose fee cannot be read", async () => {
    escrow.deposit.mockResolvedValue({ txHash: "USDCDEPOSIT-NOFEE" });
    escrow.release.mockResolvedValue({ txHash: "USDCRELEASE-NOFEE" });
    escrow.getFeeCharged.mockRejectedValue(new Error("rpc down"));
    mockHappyRail();

    const { wallet, payment } = await makeAuthorizedUsdc();
    const final = await drive(payment.id);

    expect(final.status).toBe("SETTLED");
    const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(w.cachedXlmBalance.toFixed(7)).toBe("9.9999900");
  });

  it("FAILs a USDC payment the contract rejects and releases both holds", async () => {
    escrow.deposit.mockRejectedValue(new EscrowContractError("deposit", "InvalidAmount"));

    const { wallet, payment } = await makeAuthorizedUsdc();
    const final = await drive(payment.id);

    expect(final.status).toBe("FAILED");
    const usdc = await db.walletBalance.findUniqueOrThrow({
      where: { walletId_asset: { walletId: wallet.id, asset: "USDC" } },
    });
    expect(usdc.cached.toFixed(7)).toBe("50.0000000");
    expect(usdc.reserved.toFixed(7)).toBe("0.0000000");
    const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(w.reservedXlm.toFixed(7)).toBe("0.0000000");
    expect(createPayout).not.toHaveBeenCalled();
  });

  it("FAILs and releases the reservation when the contract rejects the deposit", async () => {
    escrow.deposit.mockRejectedValue(new EscrowContractError("deposit", "InvalidAmount"));

    const { wallet, payment } = await makeAuthorized();
    const final = await drive(payment.id);

    expect(final.status).toBe("FAILED");
    expect(final.failureReason).toMatch(/InvalidAmount/);
    const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(w.reservedXlm.toFixed(7)).toBe("0.0000000");
    expect(createPayout).not.toHaveBeenCalled();
  });

  it("leaves the deposit to the run that marked it first", async () => {
    const { payment } = await makeAuthorized();
    const jobId = escrowJobId(payment.id).toString("hex");
    // Another worker takes the payment over while this one is still getting ready.
    escrow.getTimeout.mockImplementationOnce(async () => {
      await db.payment.update({ where: { id: payment.id }, data: { escrowJobId: jobId } });
      return 120;
    });
    vi.stubEnv("ESCROW_TIMEOUT_LEDGERS", "120");
    await processSettleJob({ data: { paymentId: payment.id } });
    vi.unstubAllEnvs();
    expect(escrow.deposit).not.toHaveBeenCalled();
    expect(await db.payment.findUniqueOrThrow({ where: { id: payment.id } })).toMatchObject({
      status: "AUTHORIZED",
      escrowJobId: jobId,
    });
  });

  it("does not fail a payment whose deposit the escrow says it already has", async () => {
    escrow.deposit.mockRejectedValue(new EscrowContractError("deposit", "JobExists"));
    escrow.release.mockResolvedValue({ txHash: "RELEASEHASH-J" });
    mockHappyRail();
    const { wallet, payment } = await makeAuthorized();
    escrow.getJob.mockResolvedValue(held(wallet.stellarPublicKey));
    expect((await drive(payment.id)).status).toBe("SETTLED");
  });

  it("lets the confirm step decide a deposit that was sent but not seen landing", async () => {
    escrow.deposit.mockRejectedValue(new EscrowTxFailedError("deposit", "SLOWHASH", "NOT_FOUND"));
    escrow.release.mockResolvedValue({ txHash: "RELEASEHASH-S" });
    mockHappyRail();

    const { payment } = await makeAuthorized();
    const final = await drive(payment.id);

    expect(final.status).toBe("SETTLED");
    expect(final.stellarTxHash).toBe("SLOWHASH");
    expect(confirmTx).toHaveBeenCalledWith("SLOWHASH");
  });

  describe("a deposit nobody saw land", () => {
    // As the deposit left it: sent, its hash saved, and never confirmed.
    async function submitted(ageMs: number) {
      const made = await makeAuthorized();
      await db.payment.update({
        where: { id: made.payment.id },
        data: {
          status: "STELLAR_SUBMITTED",
          stellarTxHash: "SLOWHASH",
          escrowJobId: escrowJobId(made.payment.id).toString("hex"),
          updatedAt: new Date(Date.now() - ageMs),
        },
      });
      const settle = async () => {
        await processSettleJob({ data: { paymentId: made.payment.id } });
        const { status } = await db.payment.findUniqueOrThrow({ where: { id: made.payment.id } });
        const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: made.wallet.id } });
        return { status, reserved: w.reservedXlm.toFixed(7) };
      };
      return { ...made, settle };
    }
    const LONG_AGO = 10 * 60_000;

    it.each([
      ["has not caught up", () => confirmTx.mockResolvedValue(false)],
      ["is down", () => confirmTx.mockRejectedValue(new Error("Horizon 504"))],
    ])("is confirmed by the contract when Horizon %s", async (_why, horizon) => {
      horizon();
      const { wallet, settle } = await submitted(LONG_AGO);
      escrow.getJob.mockResolvedValue(held(wallet.stellarPublicKey));
      expect(await settle()).toEqual({ status: "STELLAR_CONFIRMED", reserved: "0.0000000" });
    });

    it.each([
      ["the contract cannot be read", LONG_AGO, () => Promise.reject(new Error("rpc down"))],
      ["the network could still take it", 0, () => Promise.resolve(null)],
    ])("keeps the hold and checks again while %s", async (_why, ageMs, getJob) => {
      confirmTx.mockResolvedValue(false);
      escrow.getJob.mockImplementation(getJob);
      const { payment, settle } = await submitted(ageMs);
      expect(await settle()).toEqual({ status: "STELLAR_SUBMITTED", reserved: "8.3333434" });
      expect(enqueueSettle).toHaveBeenCalledWith(payment.id, { delayMs: expect.any(Number) });
    });

    it("keeps the hold while the RPC server is behind the network", async () => {
      confirmTx.mockResolvedValue(false);
      escrow.getJob.mockResolvedValue(null);
      escrow.getLastClosedLedger.mockResolvedValueOnce({
        sequence: 1,
        closedAt: new Date(Date.now() - LONG_AGO),
      });
      const { settle } = await submitted(LONG_AGO);
      expect(await settle()).toEqual({ status: "STELLAR_SUBMITTED", reserved: "8.3333434" });
    });

    it("fails, and releases the hold, once it can no longer land", async () => {
      confirmTx.mockResolvedValue(false);
      escrow.getJob.mockResolvedValue(null);
      const { settle } = await submitted(LONG_AGO);
      expect(await settle()).toEqual({ status: "FAILED", reserved: "0.0000000" });
      // "No job" has to come from the ledger that is past the deposit's time, or a later one.
      expect(escrow.getJob).toHaveBeenCalledWith(expect.any(Buffer), { asOf: 1 });
    });
  });

  it("does not deposit again after a run that may have, and settles what landed", async () => {
    escrow.release.mockResolvedValue({ txHash: "RELEASEHASH-R" });
    mockHappyRail();

    const { wallet, payment } = await makeAuthorized();
    escrow.getJob.mockResolvedValue(held(wallet.stellarPublicKey));
    await db.payment.update({
      where: { id: payment.id },
      data: { escrowJobId: escrowJobId(payment.id).toString("hex") },
    });
    const final = await drive(payment.id);

    expect(final.status).toBe("SETTLED");
    expect(escrow.deposit).not.toHaveBeenCalled();
    expect(final.stellarTxHash).toBeNull(); // hash lost; the contract's job proved it
    expect(confirmTx).not.toHaveBeenCalledWith(null);
    const debits = await db.walletTransaction.count({
      where: { walletId: wallet.id, type: "PAYMENT_DEBIT" },
    });
    expect(debits).toBe(1);
  });

  describe("a database error around the deposit", () => {
    it("before it is sent: the payment fails and its hold is given back", async () => {
      const { wallet, payment } = await makeAuthorized();
      const updateMany = vi.spyOn(db.payment, "updateMany");
      escrow.deposit.mockImplementation(async ({ beforeSend }) => {
        updateMany.mockRejectedValueOnce(new Error("connection lost"));
        await beforeSend("DEPOSITHASH-UNSENT");
      });
      const final = await drive(payment.id);
      updateMany.mockRestore();

      expect(final).toMatchObject({ status: "FAILED", stellarTxHash: null, escrowJobId: null });
      const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
      expect([w.cachedXlmBalance.toFixed(7), w.reservedXlm.toFixed(7)]).toEqual([
        "100.0000000",
        "0.0000000",
      ]);
    });

    it("right after it is sent, in a run that saves nothing more: its fee is still taken", async () => {
      mockHappyRail();
      escrow.release.mockResolvedValue({ txHash: "RELEASEHASH-DB" });
      escrow.getFeeCharged.mockResolvedValue(dec("0.1060597"));
      const { wallet, payment } = await makeAuthorized();
      escrow.getJob.mockResolvedValue(held(wallet.stellarPublicKey));
      const gone = () => Promise.reject(new Error("the worker stopped")) as never;
      const writes = [vi.spyOn(db.payment, "update"), vi.spyOn(db.payment, "updateMany")];
      const real = escrowFor.getMockImplementation()!;
      escrowFor.mockImplementationOnce((asset) => ({
        ...real(asset),
        deposit: async (input) => {
          const sent = await real(asset).deposit(input);
          for (const write of writes) write.mockImplementation(gone);
          return sent;
        },
      }));
      escrow.deposit.mockResolvedValue({ txHash: "DEPOSITHASH-DB" });
      await processSettleJob({ data: { paymentId: payment.id } });
      for (const write of writes) write.mockRestore();

      const final = await drive(payment.id);
      expect(final).toMatchObject({ status: "SETTLED", stellarTxHash: "DEPOSITHASH-DB" });
      expect(escrow.deposit).toHaveBeenCalledTimes(1);
      const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
      expect(w.cachedXlmBalance.toFixed(7)).toBe("91.5605969");
      expect(w.reservedXlm.toFixed(7)).toBe("0.0000000");
    });

    it("while debiting it: the payment and its hold stay, and it is looked at again", async () => {
      escrow.deposit.mockResolvedValue({ txHash: "DEPOSITHASH-DB2" });
      confirmTx.mockResolvedValue(true);
      const { wallet, payment } = await makeAuthorized();
      await processSettleJob({ data: { paymentId: payment.id } });
      const transaction = vi
        .spyOn(db, "$transaction")
        .mockRejectedValueOnce(new Error("transaction timed out"));
      enqueueSettle.mockClear();
      await processSettleJob({ data: { paymentId: payment.id } });
      transaction.mockRestore();

      const after = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
      const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
      expect([after.status, w.reservedXlm.toFixed(7)]).toEqual(["STELLAR_SUBMITTED", "8.3333434"]);
      expect(enqueueSettle).toHaveBeenCalledWith(payment.id, { delayMs: expect.any(Number) });
    });
  });

  it("debits the escrow fee without touching what another payment holds", async () => {
    escrow.deposit.mockResolvedValue({ txHash: "DEPOSITHASH-FEE2" });
    confirmTx.mockResolvedValue(true);
    escrow.getFeeCharged.mockResolvedValue(dec("0.1000000"));
    const { wallet, payment } = await makeAuthorized();
    await db.custodialWallet.update({
      where: { id: wallet.id },
      data: { reservedXlm: "18.3333434" }, // 10 of it for another payment
    });
    for (let i = 0; i < 2; i++) await processSettleJob({ data: { paymentId: payment.id } });
    const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(w.reservedXlm.toFixed(7)).toBe("10.0000000");
    expect(w.cachedXlmBalance.toFixed(7)).toBe("91.5666566");
  });

  describe("a payer's own take-back whose answer was lost", () => {
    async function takenBack(refundSubmittedAt: Date) {
      const made = await makeAuthorized();
      await db.custodialWallet.update({
        where: { id: made.wallet.id },
        data: { cachedXlmBalance: "91.6666566", reservedXlm: "0" },
      });
      await db.payment.update({
        where: { id: made.payment.id },
        data: {
          status: "REFUND_PENDING",
          escrowJobId: escrowJobId(made.payment.id).toString("hex"),
          refundSubmittedAt,
        },
      });
      await db.paymentEvent.create({
        data: {
          paymentId: made.payment.id,
          toStatus: "REFUND_PENDING",
          detail: { awaitsPayerRefund: true },
        },
      });
      escrow.getJob.mockResolvedValue(held(made.wallet.stellarPublicKey, "Refunded"));
      await processSettleJob({ data: { paymentId: made.payment.id } });
      const { status } = await db.payment.findUniqueOrThrow({ where: { id: made.payment.id } });
      const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: made.wallet.id } });
      return [status, w.cachedXlmBalance.toFixed(7)];
    }

    it("is credited once the contract says it went through", async () => {
      expect(await takenBack(new Date(0))).toEqual(["REFUNDED", "100.0000000"]);
    });

    it("is left to the request making it while that is still running", async () => {
      expect(await takenBack(new Date())).toEqual(["REFUND_PENDING", "91.6666566"]);
    });
  });

  it("refunds instead of paying a merchant suspended, or back in review, since the payer paid", async () => {
    escrow.refund.mockResolvedValue({ txHash: "REFUND-SUSPENDED" });
    const { wallet, merchant, payment } = await makeAuthorized();
    await db.payment.update({
      where: { id: payment.id },
      data: { status: "STELLAR_CONFIRMED", escrowJobId: escrowJobId(payment.id).toString("hex") },
    });
    escrow.getJob.mockResolvedValue(held(wallet.stellarPublicKey));
    await db.merchant.update({ where: { id: merchant.id }, data: { status: "PENDING_REVIEW" } });
    expect((await drive(payment.id)).status).toBe("REFUNDED");
    expect(createPayout).not.toHaveBeenCalled();
  });

  it("sends no payout to a merchant suspended while the escrow was being read", async () => {
    const { wallet, merchant, payment } = await makeAuthorized();
    await db.payment.update({
      where: { id: payment.id },
      data: { status: "STELLAR_CONFIRMED", escrowJobId: escrowJobId(payment.id).toString("hex") },
    });
    escrow.refund.mockResolvedValue({ txHash: "REFUND-MIDWAY" });
    escrow.getJob
      .mockResolvedValue(held(wallet.stellarPublicKey))
      .mockImplementationOnce(async () => {
        await db.merchant.update({ where: { id: merchant.id }, data: { status: "SUSPENDED" } });
        return held(wallet.stellarPublicKey);
      });
    await processSettleJob({ data: { paymentId: payment.id } });
    expect((await drive(payment.id)).status).toBe("REFUNDED");
    expect(createPayout).not.toHaveBeenCalled();
  });

  it("holds a payment whose transfer turns out to be another payment's", async () => {
    const { payment } = await makeAuthorized();
    await db.payment.update({
      where: { id: payment.id },
      data: { status: "PAYOUT_SUBMITTED", payoutRef: "tr_x", payoutRequestedAt: new Date() },
    });
    getPayoutStatus.mockResolvedValue({
      state: "SETTLED",
      netPhp: dec("100.00"),
      madeFor: "TXN-OTHERPAY",
    });
    await processSettleJob({ data: { paymentId: payment.id } });
    const after = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect([after.status, after.failureReason]).toEqual([
      "PAYOUT_SUBMITTED",
      "manual_review:payout_response_mismatch",
    ]);
  });

  it("sends no new payout on a retry while the merchant's account is not approved", async () => {
    const { wallet, merchant, payment } = await makeAuthorized();
    await db.payment.update({
      where: { id: payment.id },
      data: {
        status: "STELLAR_CONFIRMED",
        escrowJobId: escrowJobId(payment.id).toString("hex"),
        payoutRequestedAt: new Date(),
      },
    });
    await db.merchant.update({ where: { id: merchant.id }, data: { status: "PENDING_REVIEW" } });
    escrow.getJob.mockResolvedValue(held(wallet.stellarPublicKey));
    createPayout.mockRejectedValue(new PayoutNotFoundError(payment.reference));
    await processSettleJob({ data: { paymentId: payment.id } });
    expect(createPayout).toHaveBeenCalledWith(expect.objectContaining({ onlyExisting: true }));
  });

  it("does not move a payment on without the mark another run took back", async () => {
    const { payment } = await makeAuthorized();
    const marked = await db.payment.update({
      where: { id: payment.id },
      data: { escrowJobId: escrowJobId(payment.id).toString("hex") },
    });
    // The run reads the payment with its mark, and the mark is gone right after.
    const updateMany = db.payment.updateMany.bind(db.payment);
    const spy = vi.spyOn(db.payment, "updateMany").mockImplementationOnce((async (args: never) => {
      await db.payment.update({ where: { id: marked.id }, data: { escrowJobId: null } });
      return updateMany(args);
    }) as never);
    await processSettleJob({ data: { paymentId: payment.id } });
    spy.mockRestore();
    const after = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect([after.status, after.escrowJobId]).toEqual(["AUTHORIZED", null]);
  });

  it("moves a payment on by its hash alone, from before the escrow was switched on", async () => {
    const { payment } = await makeAuthorized();
    await db.payment.update({ where: { id: payment.id }, data: { stellarTxHash: "DIRECTHASH" } });
    await processSettleJob({ data: { paymentId: payment.id } });
    expect((await db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe(
      "STELLAR_SUBMITTED",
    );
  });

  it("sends no new payout on a retry once the payer has the crypto back", async () => {
    const { wallet, payment } = await makeAuthorized();
    await db.payment.update({
      where: { id: payment.id },
      data: {
        status: "STELLAR_CONFIRMED",
        escrowJobId: escrowJobId(payment.id).toString("hex"),
        payoutRequestedAt: new Date(),
      },
    });
    escrow.getJob.mockResolvedValue(held(wallet.stellarPublicKey, "Refunded"));
    createPayout.mockRejectedValue(new PayoutNotFoundError(payment.reference));

    await processSettleJob({ data: { paymentId: payment.id } });

    expect(createPayout).toHaveBeenCalledWith(expect.objectContaining({ onlyExisting: true }));
    // A person says what happened: neither paid again nor refunded on a guess.
    const after = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(after.status).toBe("STELLAR_CONFIRMED");
    expect(after.failureReason).toBe("manual_review:payout_not_found_after_deadline");
  });

  it("stays PAYOUT_SUBMITTED and re-checks — never refunds — when the release fails", async () => {
    escrow.deposit.mockResolvedValue({ txHash: "DEPOSITHASH-F" });
    escrow.release.mockRejectedValueOnce(new Error("soroban rpc unavailable"));
    mockHappyRail();

    const { payment } = await makeAuthorized();
    let p = await drive(payment.id);
    expect(p.status).toBe("PAYOUT_SUBMITTED");
    expect(escrow.refund).not.toHaveBeenCalled();
    expect(enqueueSettle).toHaveBeenCalledWith(payment.id, { delayMs: 30_000 });

    escrow.release.mockResolvedValue({ txHash: "RELEASEHASH-F" });
    await processSettleJob({ data: { paymentId: payment.id } });
    p = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("SETTLED");
    expect(p.escrowReleaseTxHash).toBe("RELEASEHASH-F");
  });

  it("does not settle when the payment was held for review while its release waited its turn", async () => {
    escrow.deposit.mockResolvedValue({ txHash: "DEPOSITHASH-H" });
    mockHappyRail();
    const { payment } = await makeAuthorized();
    escrow.release.mockImplementation(
      async (_jobId: Buffer, stillWanted: () => Promise<boolean>) => {
        expect(await stillWanted()).toBe(true);
        await db.payment.update({
          where: { id: payment.id },
          data: { failureReason: "manual_review:test" },
        });
        return (await stillWanted()) ? { txHash: "RELEASEHASH-H" } : null;
      },
    );

    const after = await drive(payment.id);
    expect(after.status).toBe("PAYOUT_SUBMITTED");
    expect(after.escrowReleaseTxHash).toBeNull();
    expect(escrow.release).toHaveBeenCalledTimes(1);
  });

  it("never refunds a payout another job recorded first while this one asked for it", async () => {
    escrow.deposit.mockResolvedValue({ txHash: "DEPOSITHASH-R" });
    mockHappyRail();

    const { payment } = await makeAuthorized();
    await processSettleJob({ data: { paymentId: payment.id } }); // → STELLAR_SUBMITTED
    await processSettleJob({ data: { paymentId: payment.id } }); // → STELLAR_CONFIRMED
    // A second settle job asks for the same payout (same reference) and records
    // it while this one is still waiting on the rail.
    createPayout.mockImplementationOnce(async () => {
      await db.payment.update({ where: { id: payment.id }, data: { payoutRef: "disb-1" } });
      await applyTransition(
        db,
        { id: payment.id, status: "STELLAR_CONFIRMED" },
        "PAYOUT_SUBMITTED",
      );
      return { payoutRef: "disb-1" };
    });
    enqueueSettle.mockClear();
    await processSettleJob({ data: { paymentId: payment.id } });

    const p = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("PAYOUT_SUBMITTED");
    expect(p.failureReason).toBeNull();
    expect(escrow.refund).not.toHaveBeenCalled();
    expect(enqueueSettle).toHaveBeenCalledWith(payment.id);
  });

  it("treats NotHeld on a release rerun as done when the job is already released", async () => {
    escrow.deposit.mockResolvedValue({ txHash: "DEPOSITHASH-N" });
    escrow.release.mockRejectedValue(new EscrowContractError("release", "NotHeld"));
    mockHappyRail();

    const { wallet, payment } = await makeAuthorized();
    escrow.getJob.mockResolvedValue(held(wallet.stellarPublicKey, "Released"));
    const final = await drive(payment.id);

    expect(final.status).toBe("SETTLED");
    expect(final.escrowReleaseTxHash).toBeNull();
  });

  it("refunds through the contract when the payout fails, and credits the payer once", async () => {
    escrow.deposit.mockResolvedValue({ txHash: "DEPOSITHASH-X" });
    escrow.refund.mockResolvedValue({ txHash: "ESCROWREFUND-X" });
    mockHappyRail();
    getPayoutStatus.mockResolvedValue({ state: "FAILED", failureCode: "INVALID_DESTINATION" });

    const { wallet, payment } = await makeAuthorized();
    const final = await drive(payment.id);

    expect(final.status).toBe("REFUNDED");
    expect(final.refundTxHash).toBe("ESCROWREFUND-X");
    expect(escrow.refund.mock.calls[0]![0].equals(escrowJobId(payment.id))).toBe(true);
    expect(escrow.release).not.toHaveBeenCalled();
    expect(sendAsset).not.toHaveBeenCalled(); // not from the treasury

    const credits = await db.walletTransaction.findMany({
      where: { walletId: wallet.id, type: "REFUND_CREDIT" },
    });
    expect(credits).toHaveLength(1);
    expect(credits[0]!.amount.toFixed(7)).toBe("8.3333434");
    expect(credits[0]!.stellarTxHash).toBe("ESCROWREFUND-X");
    const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(w.cachedXlmBalance.toFixed(7)).toBe("100.0000000");
  });

  it("refunds a failed USDC payment from the USDC escrow, in USDC", async () => {
    escrow.deposit.mockResolvedValue({ txHash: "USDCDEPOSIT-X" });
    escrow.refund.mockResolvedValue({ txHash: "USDCREFUND-X" });
    escrow.getFeeCharged.mockResolvedValue(dec("0.1060597"));
    mockHappyRail();
    getPayoutStatus.mockResolvedValue({ state: "FAILED", failureCode: "INVALID_DESTINATION" });

    const { wallet, payment } = await makeAuthorizedUsdc();
    const final = await drive(payment.id);

    expect(final.status).toBe("REFUNDED");
    expect(final.refundTxHash).toBe("USDCREFUND-X");
    // A contract call on the USDC instance: the treasury sends nothing itself.
    expect(escrow.refund.mock.calls[0]![0].equals(escrowJobId(payment.id))).toBe(true);
    expect(escrowFor.mock.calls.every(([asset]) => asset === "USDC")).toBe(true);
    expect(escrow.release).not.toHaveBeenCalled();
    expect(sendAsset).not.toHaveBeenCalled();

    const credits = await db.walletTransaction.findMany({
      where: { walletId: wallet.id, type: "REFUND_CREDIT" },
    });
    expect(credits).toHaveLength(1);
    expect(credits[0]!.asset).toBe("USDC");
    expect(credits[0]!.amount.toFixed(7)).toBe("1.6039000");
    expect(credits[0]!.stellarTxHash).toBe("USDCREFUND-X");
    const usdc = await db.walletBalance.findUniqueOrThrow({
      where: { walletId_asset: { walletId: wallet.id, asset: "USDC" } },
    });
    expect(usdc.cached.toFixed(7)).toBe("50.0000000"); // debited, then restored
    expect(usdc.reserved.toFixed(7)).toBe("0.0000000");
    // The XLM spent on the deposit's fees is not returned, and no XLM is credited.
    const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(w.cachedXlmBalance.toFixed(7)).toBe("9.8939403");
  });

  it("retries soon when the network turns the refund away, and keeps why it was refunded", async () => {
    escrow.deposit.mockResolvedValue({ txHash: "DEPOSITHASH-B" });
    // Another payment's transaction from the treasury was still on its way.
    escrow.refund.mockRejectedValueOnce(new EscrowNotSentError("refund", "TRY_AGAIN_LATER"));
    escrow.refund.mockResolvedValue({ txHash: "ESCROWREFUND-B" });
    mockHappyRail();
    getPayoutStatus.mockResolvedValue({ state: "FAILED", failureCode: "INVALID_DESTINATION" });

    const { wallet, payment } = await makeAuthorized();
    const read = () => db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    while (escrow.refund.mock.calls.length === 0) {
      enqueueSettle.mockClear();
      await processSettleJob({ data: { paymentId: payment.id } });
    }

    const waiting = await read();
    expect(waiting.status).toBe("REFUND_PENDING");
    expect(waiting.refundSubmittedAt).toBeNull(); // nothing moved, so the claim is dropped
    expect(bankRefusedPayout(waiting.failureReason)).toBe(true);
    expect(enqueueSettle).toHaveBeenCalledWith(payment.id, { delayMs: 30_000 });

    await processSettleJob({ data: { paymentId: payment.id } });
    const final = await read();
    expect(final.status).toBe("REFUNDED");
    expect(final.refundTxHash).toBe("ESCROWREFUND-B");
    expect(
      await db.walletTransaction.count({ where: { walletId: wallet.id, type: "REFUND_CREDIT" } }),
    ).toBe(1);
  });

  it("resumes a USDC refund left unfinished, once the earlier attempt has expired", async () => {
    escrow.deposit.mockResolvedValue({ txHash: "USDCDEPOSIT-S" });
    // The first refund is cut off without an answer, so its claim stays.
    escrow.refund.mockRejectedValueOnce(new Error("soroban rpc unavailable"));
    mockHappyRail();
    getPayoutStatus.mockResolvedValue({ state: "FAILED", failureCode: "INVALID_DESTINATION" });

    const { wallet, payment } = await makeAuthorizedUsdc();
    const stuck = await drive(payment.id);
    expect(stuck.status).toBe("REFUND_PENDING");
    expect(escrow.refund).toHaveBeenCalledTimes(1); // reruns wait for the claim to expire

    // What the reconcile job does for a stuck refund: run the settle job again.
    await db.payment.update({
      where: { id: payment.id },
      data: { refundSubmittedAt: new Date(Date.now() - 6 * 60_000) },
    });
    escrow.refund.mockResolvedValue({ txHash: "USDCREFUND-S" });
    await processSettleJob({ data: { paymentId: payment.id } });

    const final = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(final.status).toBe("REFUNDED");
    expect(final.refundTxHash).toBe("USDCREFUND-S");
    const usdc = await db.walletBalance.findUniqueOrThrow({
      where: { walletId_asset: { walletId: wallet.id, asset: "USDC" } },
    });
    expect(usdc.cached.toFixed(7)).toBe("50.0000000");
    expect(
      await db.walletTransaction.count({ where: { walletId: wallet.id, type: "REFUND_CREDIT" } }),
    ).toBe(1);
  });

  it("treats NotHeld on a refund rerun as done, without crediting twice", async () => {
    const { wallet, payment } = await makeAuthorized();
    await db.payment.update({
      where: { id: payment.id },
      data: {
        status: "REFUND_PENDING",
        escrowJobId: escrowJobId(payment.id).toString("hex"),
        // a crashed attempt, long expired
        refundSubmittedAt: new Date(Date.now() - 10 * 60_000),
      },
    });
    escrow.refund.mockRejectedValue(new EscrowContractError("refund", "NotHeld"));
    escrow.getJob.mockResolvedValue(held(wallet.stellarPublicKey, "Refunded"));

    await processSettleJob({ data: { paymentId: payment.id } });
    await processSettleJob({ data: { paymentId: payment.id } }); // terminal: no-op

    const p = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("REFUNDED");
    expect(
      await db.walletTransaction.count({ where: { walletId: wallet.id, type: "REFUND_CREDIT" } }),
    ).toBe(1);
  });

  it("stays REFUND_PENDING when the job was released instead of refunded", async () => {
    const { wallet, payment } = await makeAuthorized();
    await db.payment.update({
      where: { id: payment.id },
      data: { status: "REFUND_PENDING", escrowJobId: escrowJobId(payment.id).toString("hex") },
    });
    escrow.refund.mockRejectedValue(new EscrowContractError("refund", "NotHeld"));
    escrow.getJob.mockResolvedValue(held(wallet.stellarPublicKey, "Released"));

    await processSettleJob({ data: { paymentId: payment.id } });

    const p = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("REFUND_PENDING");
    expect(p.failureReason).toMatch(/NotHeld/);
    expect(await db.walletTransaction.count({ where: { type: "REFUND_CREDIT" } })).toBe(0);
  });

  it("does not start a second escrow refund while one is in flight", async () => {
    const { payment } = await makeAuthorized();
    await db.payment.update({
      where: { id: payment.id },
      data: {
        status: "REFUND_PENDING",
        escrowJobId: escrowJobId(payment.id).toString("hex"),
        refundSubmittedAt: new Date(), // claimed moments ago by another job
      },
    });

    await processSettleJob({ data: { paymentId: payment.id } });

    expect(escrow.refund).not.toHaveBeenCalled();
    const p = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("REFUND_PENDING");
  });

  it("clears the claim when the contract rejects the refund, so a retry can run", async () => {
    const { payment } = await makeAuthorized();
    await db.payment.update({
      where: { id: payment.id },
      data: { status: "REFUND_PENDING", escrowJobId: escrowJobId(payment.id).toString("hex") },
    });
    escrow.refund
      .mockRejectedValueOnce(new EscrowContractError("refund", "NotInitialized"))
      .mockResolvedValueOnce({ txHash: "ESCROWREFUND-RETRY" });

    await processSettleJob({ data: { paymentId: payment.id } });
    let p = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("REFUND_PENDING");
    expect(p.refundSubmittedAt).toBeNull();

    await processSettleJob({ data: { paymentId: payment.id } });
    p = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("REFUNDED");
    expect(p.refundTxHash).toBe("ESCROWREFUND-RETRY");
  });

  it("stays REFUND_PENDING without claiming when the admin key is missing", async () => {
    delete process.env.HEYPAY_TREASURY_SECRET_ENC;
    const { payment } = await makeAuthorized();
    await db.payment.update({
      where: { id: payment.id },
      data: { status: "REFUND_PENDING", escrowJobId: escrowJobId(payment.id).toString("hex") },
    });

    await processSettleJob({ data: { paymentId: payment.id } });

    const p = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("REFUND_PENDING");
    expect(p.refundSubmittedAt).toBeNull();
    expect(escrow.refund).not.toHaveBeenCalled();
  });

  describe("escrow deadline", () => {
    const CANCELLED_REASON =
      "The merchant was not paid within the time limit, so this payment was cancelled";

    // held() jobs have deadline ledger 100. The ledger is before the deadline when
    // the payout is requested and past it at the next check, unless a test says so.
    function mockPendingPayout(wallet: { stellarPublicKey: string }) {
      escrow.deposit.mockResolvedValue({ txHash: "DEPOSITHASH-EXP" });
      escrow.getJob.mockResolvedValue(held(wallet.stellarPublicKey));
      escrow.getLatestLedger.mockResolvedValueOnce(50).mockResolvedValue(100);
      confirmTx.mockResolvedValue(true);
      createPayout.mockResolvedValue({ payoutRef: "disb-exp" });
      getPayoutStatus.mockResolvedValue({ state: "PENDING", railStatus: "ACCEPTED" });
    }

    it("stops the payout and leaves the refund to the payer once the deadline has passed", async () => {
      const { wallet, payment } = await makeAuthorized();
      mockPendingPayout(wallet);
      cancelPayout.mockResolvedValue({ state: "FAILED", failureCode: "CANCELLED" });

      const final = await drive(payment.id);

      expect(cancelPayout).toHaveBeenCalledWith("disb-exp");
      expect(final.status).toBe("REFUND_PENDING");
      expect(final.failureReason).toBe(CANCELLED_REASON);
      // The crypto stays in the escrow: neither HeyPay's refund nor a release runs,
      // however many times the job is re-driven.
      expect(escrow.refund).not.toHaveBeenCalled();
      expect(escrow.release).not.toHaveBeenCalled();
      expect(final.refundTxHash).toBeNull();
      const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
      expect(w.cachedXlmBalance.toFixed(7)).toBe("91.6666566");
      expect(
        await db.auditLog.count({ where: { action: "payment.cancelled_at_escrow_deadline" } }),
      ).toBe(1);
    });

    it("keeps waiting when the rail can no longer stop the payout", async () => {
      const { wallet, payment } = await makeAuthorized();
      mockPendingPayout(wallet);
      cancelPayout.mockResolvedValue({ state: "PENDING", railStatus: "REQUESTED" });

      const final = await drive(payment.id);

      expect(final.status).toBe("PAYOUT_SUBMITTED");
      expect(final.failureReason).toBeNull();
      expect(enqueueSettle).toHaveBeenCalledWith(payment.id, { delayMs: expect.any(Number) });
    });

    it("settles when the payout turns out to be paid already", async () => {
      const { wallet, payment } = await makeAuthorized();
      mockPendingPayout(wallet);
      cancelPayout.mockResolvedValue({ state: "SETTLED", netPhp: dec("100") });
      escrow.release.mockResolvedValue({ txHash: "RELEASEHASH-EXP" });

      const final = await drive(payment.id);

      expect(final.status).toBe("SETTLED");
      expect(final.escrowReleaseTxHash).toBe("RELEASEHASH-EXP");
    });

    it("does not touch the payout before the deadline", async () => {
      const { wallet, payment } = await makeAuthorized();
      mockPendingPayout(wallet);
      escrow.getLatestLedger.mockReset().mockResolvedValue(50);

      const final = await drive(payment.id);

      expect(final.status).toBe("PAYOUT_SUBMITTED");
      expect(cancelPayout).not.toHaveBeenCalled();
    });

    it("never cancels because the contract or the rail could not be asked", async () => {
      const first = await makeAuthorized();
      mockPendingPayout(first.wallet);
      // Readable when the payout is requested, not when it is checked afterwards.
      escrow.getLatestLedger
        .mockReset()
        .mockResolvedValueOnce(50)
        .mockRejectedValue(new Error("rpc down"));
      expect((await drive(first.payment.id)).status).toBe("PAYOUT_SUBMITTED");
      expect(cancelPayout).not.toHaveBeenCalled();

      const second = await makeAuthorized();
      mockPendingPayout(second.wallet);
      escrow.getLatestLedger.mockReset().mockResolvedValueOnce(50).mockResolvedValue(100);
      escrow.deposit.mockResolvedValue({ txHash: "DEPOSITHASH-EXP2" });
      createPayout.mockResolvedValue({ payoutRef: "disb-exp2" });
      cancelPayout.mockRejectedValue(new Error("xendit down"));
      expect((await drive(second.payment.id)).status).toBe("PAYOUT_SUBMITTED");
    });

    it("never starts a payout for crypto the payer has already taken back", async () => {
      // The worker was down; by the time it runs again the payer has refunded.
      const { wallet, payment } = await makeAuthorized();
      mockPendingPayout(wallet);
      escrow.getJob.mockReset().mockResolvedValue(held(wallet.stellarPublicKey, "Refunded"));
      escrow.refund.mockRejectedValue(new EscrowContractError("refund", "NotHeld"));

      const final = await drive(payment.id);

      expect(createPayout).not.toHaveBeenCalled();
      expect(final.status).toBe("REFUNDED");
      const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
      expect(w.cachedXlmBalance.toFixed(7)).toBe("100.0000000"); // credited once
    });

    it("holds the payout back while the contract cannot be read", async () => {
      const { wallet, payment } = await makeAuthorized();
      mockPendingPayout(wallet);
      escrow.getLatestLedger.mockReset().mockRejectedValue(new Error("rpc down"));

      const final = await drive(payment.id);

      expect(createPayout).not.toHaveBeenCalled();
      expect(final.status).toBe("STELLAR_CONFIRMED"); // neither paid out nor cancelled
      expect(enqueueSettle).toHaveBeenCalledWith(payment.id, { delayMs: expect.any(Number) });

      // Readable again: the payment goes on from where it stopped.
      escrow.getLatestLedger.mockReset().mockResolvedValue(50);
      getPayoutStatus.mockResolvedValue({ state: "SETTLED", netPhp: dec("100") });
      escrow.release.mockResolvedValue({ txHash: "RELEASEHASH-RPC" });
      expect((await drive(payment.id)).status).toBe("SETTLED");
    });

    it("claims the payout request before asking the rail, and keeps the claim", async () => {
      const { wallet, payment } = await makeAuthorized();
      mockPendingPayout(wallet);
      escrow.getLatestLedger.mockReset().mockResolvedValue(50);
      let claimedAtRequest: Date | null = null;
      createPayout.mockImplementation(async () => {
        const row = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
        claimedAtRequest = row.payoutRequestedAt;
        return { payoutRef: "disb-claim" };
      });

      const final = await drive(payment.id);

      expect(claimedAtRequest).not.toBeNull();
      expect(final.payoutRequestedAt).not.toBeNull();
      expect(final.payoutRef).toBe("disb-claim");
    });

    it("does not request a payout while a refund of the payment is under way", async () => {
      const { wallet, payment } = await makeAuthorized();
      mockPendingPayout(wallet);
      escrow.getLatestLedger.mockReset().mockResolvedValue(50);
      // The payer's refund claims the payment just as the payout is about to be asked.
      escrow.getJob.mockImplementation(async () => {
        const row = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
        if (row.status === "STELLAR_CONFIRMED") {
          await db.payment.update({
            where: { id: payment.id },
            data: { refundSubmittedAt: new Date() },
          });
        }
        return held(wallet.stellarPublicKey);
      });

      const final = await drive(payment.id);

      expect(createPayout).not.toHaveBeenCalled();
      expect(final.status).toBe("STELLAR_CONFIRMED");
      expect(final.payoutRequestedAt).toBeNull();
      expect(enqueueSettle).toHaveBeenCalledWith(payment.id, { delayMs: expect.any(Number) });
    });

    it("finishes a payout request an earlier run had claimed, even past the deadline", async () => {
      const { wallet, payment } = await makeAuthorized();
      mockPendingPayout(wallet);
      escrow.getLatestLedger.mockReset().mockResolvedValue(100); // past the deadline
      // As a run that stopped after its claim, before the rail answered, left it.
      await db.payment.update({
        where: { id: payment.id },
        data: {
          status: "STELLAR_CONFIRMED",
          escrowJobId: escrowJobId(payment.id).toString("hex"),
          stellarTxHash: "DEPOSITHASH-RESUME",
          payoutRequestedAt: new Date(),
        },
      });
      createPayout.mockResolvedValue({ payoutRef: "disb-resumed" });

      await processSettleJob({ data: { paymentId: payment.id } });

      // Not cancelled for being past the deadline: no refund was possible since
      // the claim, and the rail may already hold the payout.
      const after = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
      expect(createPayout).toHaveBeenCalledTimes(1);
      expect(after.status).toBe("PAYOUT_SUBMITTED");
      expect(after.payoutRef).toBe("disb-resumed");
    });

    it("does not cancel a payment whose payout request started meanwhile", async () => {
      const { wallet, payment } = await makeAuthorized();
      mockPendingPayout(wallet);
      // Another job claims the payout request while this one finds the deadline passed.
      escrow.getLatestLedger.mockReset().mockImplementation(async () => {
        await db.payment.update({
          where: { id: payment.id },
          data: { payoutRequestedAt: new Date() },
        });
        return 100;
      });

      for (let i = 0; i < 3; i++) await processSettleJob({ data: { paymentId: payment.id } });

      const after = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
      expect(after.status).not.toBe("REFUND_PENDING");
      expect(after.failureReason).toBeNull();
      expect(
        await db.auditLog.count({ where: { action: "payment.cancelled_at_escrow_deadline" } }),
      ).toBe(0);
    });

    it("never starts a payout for a payment already past its deadline", async () => {
      const { wallet, payment } = await makeAuthorized();
      mockPendingPayout(wallet);
      escrow.getLatestLedger.mockReset().mockResolvedValue(100);

      const final = await drive(payment.id);

      expect(createPayout).not.toHaveBeenCalled();
      expect(cancelPayout).not.toHaveBeenCalled();
      expect(final.status).toBe("REFUND_PENDING");
      expect(final.failureReason).toBe(CANCELLED_REASON);
      expect(escrow.refund).not.toHaveBeenCalled();
    });
  });

  it("follows the escrow for a payment deposited before the flag was turned off", async () => {
    escrow.refund.mockResolvedValue({ txHash: "ESCROWREFUND-OFF" });
    const { payment } = await makeAuthorized();
    await db.payment.update({
      where: { id: payment.id },
      data: { status: "REFUND_PENDING", escrowJobId: escrowJobId(payment.id).toString("hex") },
    });
    delete process.env.ESCROW_ENABLED;

    await processSettleJob({ data: { paymentId: payment.id } });

    const p = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("REFUNDED");
    expect(sendAsset).not.toHaveBeenCalled();
  });
});

describe("processSettleJob — the payer signed the deposit with their own wallet", () => {
  // The payer's own account. HeyPay holds no key to it and no balance for it.
  const OWN = "GOWNWALLETXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX";

  const heldFrom = (from: string, status = "Held") => ({
    from,
    amount: dec("8.3333334"),
    deadlineLedger: 100,
    status,
  });

  beforeEach(() => {
    process.env.ESCROW_ENABLED = "true";
    for (const fn of Object.values(escrow)) fn.mockReset();
    escrow.getJob.mockResolvedValue(heldFrom(OWN));
    escrow.getLatestLedger.mockResolvedValue(50);
  });

  /**
   * A payment whose deposit the payer signed and handed over: recorded with its
   * hash, AUTHORIZED, and nothing held in the payer's HeyPay wallet for it. The
   * 1 XLM on hold there belongs to something else and must stay as it is.
   */
  async function makePayerSigned(opts?: { quoteExpiresInMs?: number; txHash?: string | null }) {
    const { user, wallet } = await makePayer({
      cachedXlm: "100.0000000",
      reservedXlm: "1.0000000",
    });
    const { merchant } = await makeMerchant({ accountNumber: "9988776655" });
    const created = await db.payment.create({
      data: {
        reference: newPaymentReference(),
        payerId: user.id,
        merchantId: merchant.id,
        amountPhp: "100.00",
        quotedRate: "12.00000000",
        amountAsset: "8.3333334",
        networkFeeXlm: "0.0000100",
        status: "AUTHORIZED",
        quoteExpiresAt: new Date(Date.now() + (opts?.quoteExpiresInMs ?? 60_000)),
        externalPublicKey: OWN,
      },
    });
    const payment = await db.payment.update({
      where: { id: created.id },
      data: {
        escrowJobId: escrowJobId(created.id).toString("hex"),
        stellarTxHash: opts?.txHash === undefined ? "PAYERDEPOSIT1" : opts.txHash,
      },
    });
    return { user, wallet, merchant, payment };
  }

  /** The payer's HeyPay wallet is exactly as it was: no debit, credit, hold or release. */
  async function expectHeyPayWalletUntouched(walletId: string) {
    const w = await db.custodialWallet.findUniqueOrThrow({ where: { id: walletId } });
    expect(w.cachedXlmBalance.toFixed(7)).toBe("100.0000000");
    expect(w.reservedXlm.toFixed(7)).toBe("1.0000000");
    expect(await db.walletTransaction.count({ where: { walletId } })).toBe(0);
  }

  it("settles without signing, sending or debiting anything for the payer", async () => {
    escrow.release.mockResolvedValue({ txHash: "RELEASEHASH-OWN" });
    mockHappyRail();

    const { wallet, payment } = await makePayerSigned();
    const final = await drive(payment.id);

    expect(final.status).toBe("SETTLED");
    expect(final.stellarTxHash).toBe("PAYERDEPOSIT1");
    expect(final.escrowReleaseTxHash).toBe("RELEASEHASH-OWN");
    // No key of HeyPay's signed for the payer, and nothing went to the treasury directly.
    expect(escrow.deposit).not.toHaveBeenCalled();
    expect(sendAsset).not.toHaveBeenCalled();
    // The payer's wallet paid the deposit's fee; there is none to read and debit.
    expect(escrow.getFeeCharged).not.toHaveBeenCalled();
    // The release is the admin's, as for every escrowed payment.
    expect(escrow.release.mock.calls[0]![0].equals(escrowJobId(payment.id))).toBe(true);
    await expectHeyPayWalletUntouched(wallet.id);

    const confirmed = await db.paymentEvent.findFirstOrThrow({
      where: { paymentId: payment.id, toStatus: "STELLAR_CONFIRMED" },
    });
    expect(confirmed.detail).toMatchObject({ externalPublicKey: OWN, depositedAsset: "8.3333334" });
  });

  it("leaves a deposit another job confirmed first as it is, never refunded", async () => {
    const { wallet, payment } = await makePayerSigned();
    await processSettleJob({ data: { paymentId: payment.id } }); // AUTHORIZED → STELLAR_SUBMITTED
    // A re-check that ran at the same moment reads the contract and confirms the
    // deposit while this one is still reading it.
    escrow.getJob.mockImplementationOnce(async () => {
      await applyTransition(
        db,
        { id: payment.id, status: "STELLAR_SUBMITTED" },
        "STELLAR_CONFIRMED",
      );
      return heldFrom(OWN);
    });
    await processSettleJob({ data: { paymentId: payment.id } });

    const p = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("STELLAR_CONFIRMED");
    expect(p.failureReason).toBeNull();
    expect(escrow.refund).not.toHaveBeenCalled();
    await expectHeyPayWalletUntouched(wallet.id);
  });

  it("refunds a failed payout through the contract, to the payer's own account", async () => {
    createPayout.mockResolvedValue({ payoutRef: "disb-own-1" });
    getPayoutStatus.mockResolvedValue({ state: "FAILED", failureCode: "INVALID_DESTINATION" });
    escrow.refund.mockResolvedValue({ txHash: "ESCROWREFUND-OWN" });

    const { wallet, payment } = await makePayerSigned();
    const final = await drive(payment.id);

    expect(final.status).toBe("REFUNDED");
    expect(final.refundTxHash).toBe("ESCROWREFUND-OWN");
    // Signed by the admin key; the contract pays the account the deposit came from.
    expect(escrow.refund.mock.calls[0]![0].equals(escrowJobId(payment.id))).toBe(true);
    expect(sendAsset).not.toHaveBeenCalled();
    // The crypto is back in the payer's own account. HeyPay has no balance to credit.
    await expectHeyPayWalletUntouched(wallet.id);

    const refunded = await db.paymentEvent.findFirstOrThrow({
      where: { paymentId: payment.id, toStatus: "REFUNDED" },
    });
    // What the escrow held: the quoted amount, with no fee folded in.
    expect(refunded.detail).toMatchObject({ refundedAsset: "8.3333334", refundedTo: OWN });
  });

  it("waits for a deposit that has not landed while it still could", async () => {
    escrow.getJob.mockResolvedValue(null);

    const { wallet, payment } = await makePayerSigned();
    await processSettleJob({ data: { paymentId: payment.id } }); // AUTHORIZED → STELLAR_SUBMITTED
    enqueueSettle.mockClear();
    await processSettleJob({ data: { paymentId: payment.id } });

    const p = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("STELLAR_SUBMITTED");
    // The payer holds the signed transaction and can still send it: look again soon.
    expect(enqueueSettle).toHaveBeenCalledTimes(1);
    expect(enqueueSettle.mock.calls[0]![1]?.delayMs).toBeGreaterThan(0);
    await expectHeyPayWalletUntouched(wallet.id);
  });

  it("fails once the deposit can no longer land, and releases no hold it never took", async () => {
    escrow.getJob.mockResolvedValue(null);

    const { wallet, payment } = await makePayerSigned({ quoteExpiresInMs: -120_000 });
    const final = await drive(payment.id);

    expect(final.status).toBe("FAILED");
    expect(final.failureReason).toBe("stellar tx failed to confirm");
    expect(createPayout).not.toHaveBeenCalled();
    expect(escrow.refund).not.toHaveBeenCalled();
    await expectHeyPayWalletUntouched(wallet.id);
  });

  it("confirms from the contract holding the job, even after the quote has ended", async () => {
    const { payment } = await makePayerSigned({ quoteExpiresInMs: -120_000 });
    await processSettleJob({ data: { paymentId: payment.id } });
    await processSettleJob({ data: { paymentId: payment.id } });

    const p = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("STELLAR_CONFIRMED");
  });

  it("does not take a smaller deposit under the same job id for the payment's", async () => {
    // The payer deposited a sliver themselves under this payment's job id. The
    // deposit they signed for the full amount can then never land.
    escrow.getJob.mockResolvedValue({ ...heldFrom(OWN), amount: dec("0.0000001") });

    const { payment } = await makePayerSigned({ quoteExpiresInMs: -120_000 });
    const final = await drive(payment.id);

    expect(final.status).toBe("FAILED");
    // The merchant is never paid against crypto the escrow does not hold.
    expect(createPayout).not.toHaveBeenCalled();
  });

  it("does not take a job from another account for the payer's deposit", async () => {
    escrow.getJob.mockResolvedValue(heldFrom("GSOMEONEELSE"));

    const { payment } = await makePayerSigned({ quoteExpiresInMs: -120_000 });
    const final = await drive(payment.id);

    expect(final.status).toBe("FAILED");
    expect(createPayout).not.toHaveBeenCalled();
  });

  it("never fails the payment while the contract cannot be read", async () => {
    escrow.getJob.mockRejectedValue(new Error("rpc down"));

    const { payment } = await makePayerSigned({ quoteExpiresInMs: -120_000 });
    await processSettleJob({ data: { paymentId: payment.id } });
    enqueueSettle.mockClear();
    await processSettleJob({ data: { paymentId: payment.id } });

    const p = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(p.status).toBe("STELLAR_SUBMITTED");
    expect(enqueueSettle.mock.calls[0]![1]?.delayMs).toBeGreaterThan(0);
  });

  it("never pays from the HeyPay wallet when the payer's deposit was not recorded", async () => {
    const { wallet, payment } = await makePayerSigned({ txHash: null });
    await drive(payment.id);

    expect(escrow.deposit).not.toHaveBeenCalled();
    expect(sendAsset).not.toHaveBeenCalled();
    await expectHeyPayWalletUntouched(wallet.id);
  });
});
