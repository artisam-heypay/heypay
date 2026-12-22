import { beforeEach, describe, expect, it, vi } from "vitest";
import { PaymentStatus } from "@/generated/prisma/client";
import { dec } from "@/lib/money";

// In-memory worker fault-injection tests (zero contact with dev Postgres or Redis).
const mockDb = {
  payment: {
    findUnique: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  paymentEvent: {
    findFirst: vi.fn(),
  },
  walletTransaction: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  auditLog: {
    findFirst: vi.fn(),
    create: vi.fn(),
  },
  $transaction: vi.fn(),
};

const mockRail = {
  createPayout: vi.fn(),
  getPayoutStatus: vi.fn(),
  cancelPayout: vi.fn(),
};

const mockEnqueueSettle = vi.fn();
const mockRedisLocks = new Set<string>();
const mockRedisPendingHolds = new Map<string, unknown>();
const mockLockAssertHeld = vi.fn(async (paymentId: string) => mockRedisLocks.has(paymentId));
const mockLockStopRenewal = vi.fn();
const mockAcquirePaymentLock = vi.fn(async (paymentId: string) => {
  if (mockRedisLocks.has(paymentId)) return null;
  mockRedisLocks.add(paymentId);
  return {
    release: async () => {
      mockRedisLocks.delete(paymentId);
    },
    stopRenewalWithoutRelease: () => {
      mockLockStopRenewal(paymentId);
    },
    assertHeld: () => mockLockAssertHeld(paymentId),
  };
});
const mockSetPendingManualReviewHold = vi.fn(async (paymentId: string, payload: unknown) => {
  mockRedisPendingHolds.set(paymentId, payload);
});
const mockGetPendingManualReviewHold = vi.fn(
  async (paymentId: string) => mockRedisPendingHolds.get(paymentId) ?? null,
);
const mockClearPendingManualReviewHold = vi.fn(async (paymentId: string) => {
  mockRedisPendingHolds.delete(paymentId);
});
const mockAudit = vi.fn();
const mockCaptureException = vi.fn();
const mockCaptureUserEvent = vi.fn();
const mockApplyTransition = vi.fn();

vi.mock("@/server/db", () => ({ db: mockDb }));
vi.mock("@/server/rails", () => ({
  rail: mockRail,
  fastSettleEnabled: () => false,
}));
vi.mock("@/server/rails/qr", () => ({
  payoutRailFor: () => mockRail,
  qrRail: () => ({ createQrPayout: vi.fn(), getPayoutStatus: vi.fn(), cancelPayout: vi.fn() }),
}));
vi.mock("@/server/queue/queues", () => ({
  enqueueSettle: mockEnqueueSettle,
  acquirePaymentLock: mockAcquirePaymentLock,
  setPendingManualReviewHold: mockSetPendingManualReviewHold,
  getPendingManualReviewHold: mockGetPendingManualReviewHold,
  clearPendingManualReviewHold: mockClearPendingManualReviewHold,
}));
vi.mock("@/server/auth/audit", () => ({ audit: mockAudit }));
vi.mock("@/server/observability/error-tracking", () => ({
  captureException: mockCaptureException,
}));
vi.mock("@/server/observability/analytics", () => ({
  captureUserEvent: mockCaptureUserEvent,
}));
vi.mock("@/server/crypto/envelope", () => ({
  decryptSecret: () => "09171234567",
}));
const mockEscrowService = {
  deposit: vi.fn(),
  getJob: vi.fn(),
  getLatestLedger: vi.fn(),
  release: vi.fn(),
  refund: vi.fn(),
};

vi.mock("@/server/stellar/escrow", async (orig) => {
  const actual = await orig<typeof import("@/server/stellar/escrow")>();
  return {
    ...actual,
    escrowFor: () => mockEscrowService,
  };
});

vi.mock("@/server/wallet/balances", () => ({
  creditAsset: vi.fn().mockResolvedValue(dec("10.0000000")),
  debitAsset: vi.fn().mockResolvedValue(dec("8.0000000")),
  debitUnheld: vi.fn().mockResolvedValue(dec("8.0000000")),
  lockWallet: vi.fn().mockResolvedValue(undefined),
  releaseAsset: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/server/payments/state-machine", async (orig) => {
  const actual = await orig<typeof import("@/server/payments/state-machine")>();
  return {
    ...actual,
    applyTransition: mockApplyTransition,
  };
});

function makePayment(overrides: Record<string, unknown> = {}) {
  return {
    id: "pay_1",
    reference: "HP-TEST-001",
    status: PaymentStatus.STELLAR_CONFIRMED,
    asset: "USDC",
    amountAsset: dec("2.0000000"),
    amountPhp: dec("100.00"),
    networkFeeXlm: dec("0.0000100"),
    payerId: "payer_1",
    merchantId: "merch_1",
    payoutRef: null,
    payoutRequestedAt: null,
    refundTxHash: null,
    refundSubmittedAt: null,
    escrowJobId: null,
    escrowReleaseTxHash: null,
    externalPublicKey: null,
    stellarTxHash: "tx_stellar_1",
    qrphRaw: null,
    payeeName: null,
    failureReason: null,
    quoteExpiresAt: null,
    merchant: {
      id: "merch_1",
      userId: "merch_user_1",
      status: "ACTIVE",
      settlementBankCode: "GCASH",
      settlementBankName: "GCash",
      accountName: "Test Shop",
      accountNumber: "enc:secret",
      accountNumberLast4: "4567",
      payoutEmail: "shop@example.com",
    },
    payer: {
      id: "payer_1",
      wallet: { id: "wal_1", stellarPublicKey: "GPAYER123" },
    },
    ...overrides,
  };
}

describe("settle worker payout safety fault injection (#276)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRedisLocks.clear();
    mockRedisPendingHolds.clear();
    mockLockAssertHeld
      .mockReset()
      .mockImplementation(async (paymentId: string) => mockRedisLocks.has(paymentId));
    mockDb.payment.findUnique.mockReset().mockResolvedValue({ failureReason: null });
    mockDb.payment.findUniqueOrThrow.mockReset();
    mockDb.payment.updateMany.mockReset().mockResolvedValue({ count: 1 });
    mockDb.auditLog.findFirst.mockReset().mockResolvedValue(null);
    mockDb.auditLog.create.mockReset().mockResolvedValue({ id: "audit_created_1" });
    mockRail.getPayoutStatus.mockReset();
    mockRail.createPayout.mockReset();
    mockRail.cancelPayout.mockReset();
    mockDb.paymentEvent.findFirst.mockReset().mockResolvedValue(null);
    mockDb.walletTransaction.findFirst.mockReset().mockResolvedValue(null);
    mockDb.walletTransaction.findUnique.mockReset().mockResolvedValue(null);
    mockDb.$transaction
      .mockReset()
      .mockImplementation(async (fn: (tx: typeof mockDb) => Promise<unknown>) => fn(mockDb));
  });

  it("never refunds when saving payoutRef to DB fails after PayMongo accepted the transfer", async () => {
    const p = makePayment({ status: PaymentStatus.STELLAR_CONFIRMED, payoutRequestedAt: null });
    mockDb.payment.findUniqueOrThrow.mockResolvedValue(p);
    mockDb.payment.updateMany.mockResolvedValue({ count: 1 });
    mockRail.createPayout.mockResolvedValue({
      payoutRef: "tr_accepted123",
      raw: { id: "tr_accepted123" },
    });
    mockDb.payment.update.mockRejectedValueOnce(new Error("DB connection reset"));
    mockEnqueueSettle.mockResolvedValue(undefined);

    const { processSettleJob } = await import("@/server/queue/jobs/settle");
    await processSettleJob({ data: { paymentId: p.id } });

    expect(mockApplyTransition).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      PaymentStatus.REFUND_PENDING,
      expect.anything(),
    );
    expect(mockCaptureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ step: "persist_payout_ref", moneyAtRisk: true }),
    );
  });

  it("never refunds when Redis enqueueSettle fails after rail reports PENDING", async () => {
    const p = makePayment({
      status: PaymentStatus.PAYOUT_SUBMITTED,
      payoutRef: "tr_pending123",
      payoutRequestedAt: new Date(),
    });
    mockDb.payment.findUniqueOrThrow.mockResolvedValue(p);
    mockRail.getPayoutStatus.mockResolvedValue({ state: "PENDING", railStatus: "pending" });
    mockEnqueueSettle.mockRejectedValueOnce(new Error("Redis ECONNREFUSED"));

    const { processSettleJob } = await import("@/server/queue/jobs/settle");
    await processSettleJob({ data: { paymentId: p.id } });

    expect(mockApplyTransition).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      PaymentStatus.REFUND_PENDING,
      expect.anything(),
    );
  });

  it("carries ambiguity across jobs: 401 on a retry after prior claim never triggers REFUND_PENDING", async () => {
    const { PaymongoRequestError } = await import("@/server/rails/paymongo");
    const p = makePayment({
      status: PaymentStatus.STELLAR_CONFIRMED,
      payoutRequestedAt: new Date(Date.now() - 60_000), // claimed by earlier job
    });
    mockDb.payment.findUniqueOrThrow.mockResolvedValue(p);
    mockRail.createPayout.mockRejectedValueOnce(
      new PaymongoRequestError(401, "PayMongo /v2/batch_transfers rejected (401)", "unauthorized"),
    );
    mockEnqueueSettle.mockResolvedValue(undefined);

    const { processSettleJob } = await import("@/server/queue/jobs/settle");
    await processSettleJob({ data: { paymentId: p.id } });

    expect(mockRail.createPayout).toHaveBeenCalledWith(expect.objectContaining({ isRetry: true }));
    expect(mockApplyTransition).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      PaymentStatus.REFUND_PENDING,
      expect.anything(),
    );
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "payment.payout_outcome_ambiguous" }),
    );
  });

  it("escalates to manual review (neither settles nor refunds) when reported netPhp contradicts amountPhp", async () => {
    const p = makePayment({
      status: PaymentStatus.PAYOUT_SUBMITTED,
      payoutRef: "tr_mismatch123",
      amountPhp: dec("100.00"),
      payoutRequestedAt: new Date(),
    });
    mockDb.payment.findUniqueOrThrow.mockResolvedValue(p);
    mockRail.getPayoutStatus.mockResolvedValue({
      state: "SETTLED",
      railStatus: "succeeded",
      netPhp: dec("99.00"),
    });

    const { processSettleJob, PAYOUT_MANUAL_REVIEW_ACTION } =
      await import("@/server/queue/jobs/settle");
    await processSettleJob({ data: { paymentId: p.id } });

    expect(mockApplyTransition).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      PaymentStatus.SETTLED,
      expect.anything(),
    );
    expect(mockApplyTransition).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      PaymentStatus.REFUND_PENDING,
      expect.anything(),
    );
    expect(mockDb.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: PAYOUT_MANUAL_REVIEW_ACTION,
          metadata: expect.objectContaining({ reason: "payout_amount_mismatch" }),
        }),
      }),
    );
  });

  it("transitions to REFUND_PENDING on explicit terminal FAILED payout status", async () => {
    const p = makePayment({
      status: PaymentStatus.PAYOUT_SUBMITTED,
      payoutRef: "tr_failed123",
      payoutRequestedAt: new Date(),
    });
    mockDb.payment.findUniqueOrThrow.mockResolvedValue(p);
    mockRail.getPayoutStatus.mockResolvedValue({
      state: "FAILED",
      railStatus: "failed",
      failureCode: "ACCOUNT_CLOSED",
    });
    mockEnqueueSettle.mockResolvedValue(undefined);

    const { processSettleJob, NOT_MANUAL_REVIEW_FILTER } =
      await import("@/server/queue/jobs/settle");
    await processSettleJob({ data: { paymentId: p.id } });

    expect(mockApplyTransition).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      PaymentStatus.REFUND_PENDING,
      expect.anything(),
      { extraWhere: NOT_MANUAL_REVIEW_FILTER },
    );
  });

  it("blocks settlement and escrow release on the escrow-deadline path when cancelPayout returns wrong netPhp", async () => {
    const p = makePayment({
      status: PaymentStatus.PAYOUT_SUBMITTED,
      payoutRef: "tr_deadline_mismatch",
      amountPhp: dec("100.00"),
      escrowJobId: "aa".repeat(32),
      payoutRequestedAt: new Date(),
    });
    mockDb.payment.findUniqueOrThrow.mockResolvedValue(p);
    mockRail.getPayoutStatus.mockResolvedValue({ state: "PENDING", railStatus: "pending" });
    mockEscrowService.getJob.mockResolvedValue({ status: "Held", deadlineLedger: 100 });
    mockEscrowService.getLatestLedger.mockResolvedValue(150); // past deadline
    mockRail.cancelPayout.mockResolvedValue({
      state: "SETTLED",
      railStatus: "succeeded",
      netPhp: dec("99.00"), // mismatched vs 100.00!
    });

    const { processSettleJob, PAYOUT_MANUAL_REVIEW_ACTION } =
      await import("@/server/queue/jobs/settle");
    await processSettleJob({ data: { paymentId: p.id } });

    expect(mockEscrowService.release).not.toHaveBeenCalled();
    expect(mockApplyTransition).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      PaymentStatus.SETTLED,
      expect.anything(),
    );
    expect(mockDb.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: PAYOUT_MANUAL_REVIEW_ACTION,
          metadata: expect.objectContaining({ reason: "payout_amount_mismatch" }),
        }),
      }),
    );
  });

  it("escalates PaymongoResponseMismatchError immediately to manual review without re-enqueueing", async () => {
    const { PaymongoResponseMismatchError } = await import("@/server/rails/paymongo");
    const p = makePayment({
      status: PaymentStatus.STELLAR_CONFIRMED,
      payoutRequestedAt: new Date(Date.now() - 60_000),
    });
    mockDb.payment.findUniqueOrThrow.mockResolvedValue(p);
    mockRail.createPayout.mockRejectedValueOnce(
      new PaymongoResponseMismatchError("2 PayMongo transfers carry reference HP-TEST-001"),
    );

    const { processSettleJob, PAYOUT_MANUAL_REVIEW_ACTION } =
      await import("@/server/queue/jobs/settle");
    await processSettleJob({ data: { paymentId: p.id } });

    expect(mockDb.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: PAYOUT_MANUAL_REVIEW_ACTION }),
      }),
    );
    expect(mockEnqueueSettle).not.toHaveBeenCalled();
  });

  it("closes PAYOUT_SUBMITTED -> REFUND_PENDING -> REFUNDED without calling escrow.refund() or needing signer when escrow is already Refunded on-chain", async () => {
    const { EscrowContractError } = await import("@/server/stellar/escrow");
    const savedTreasury = process.env.HEYPAY_TREASURY_SECRET_ENC;
    delete process.env.HEYPAY_TREASURY_SECRET_ENC;
    try {
      const p1 = makePayment({
        status: PaymentStatus.PAYOUT_SUBMITTED,
        payoutRef: "tr_already_refunded",
        amountPhp: dec("100.00"),
        escrowJobId: "bb".repeat(32),
        payoutRequestedAt: new Date(),
      });
      mockDb.payment.findUniqueOrThrow.mockResolvedValue(p1);
      mockRail.getPayoutStatus.mockResolvedValue({
        state: "SETTLED",
        railStatus: "succeeded",
        netPhp: dec("100.00"),
      });
      mockEscrowService.release.mockRejectedValueOnce(
        new EscrowContractError("release", "NotHeld"),
      );
      mockEscrowService.getJob.mockResolvedValue({ status: "Refunded", deadlineLedger: 100 });
      mockEnqueueSettle.mockResolvedValue(undefined);

      const { processSettleJob, NOT_MANUAL_REVIEW_FILTER } =
        await import("@/server/queue/jobs/settle");
      await processSettleJob({ data: { paymentId: p1.id } });

      expect(mockApplyTransition).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        PaymentStatus.REFUND_PENDING,
        expect.anything(),
        { extraWhere: NOT_MANUAL_REVIEW_FILTER },
      );

      // Second worker run: REFUND_PENDING -> REFUNDED with NO treasury signer and ZERO escrow.refund() calls
      mockApplyTransition.mockClear();
      const p2 = makePayment({
        status: PaymentStatus.REFUND_PENDING,
        payoutRef: "tr_already_refunded",
        amountPhp: dec("100.00"),
        escrowJobId: "bb".repeat(32),
        payoutRequestedAt: new Date(),
      });
      mockDb.payment.findUniqueOrThrow.mockResolvedValue(p2);
      await processSettleJob({ data: { paymentId: p2.id } });

      expect(mockEscrowService.refund).not.toHaveBeenCalled();
      expect(mockApplyTransition).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        PaymentStatus.REFUNDED,
        expect.anything(),
      );
    } finally {
      if (savedTreasury !== undefined) process.env.HEYPAY_TREASURY_SECRET_ENC = savedTreasury;
    }
  });

  it("escalates PaymongoResponseMismatchError during PAYOUT_SUBMITTED status check and deadline cancel without re-enqueueing", async () => {
    const { PaymongoResponseMismatchError } = await import("@/server/rails/paymongo");
    const { processSettleJob, PAYOUT_MANUAL_REVIEW_ACTION } =
      await import("@/server/queue/jobs/settle");

    // 1) Status read returns mismatch
    const p1 = makePayment({
      status: PaymentStatus.PAYOUT_SUBMITTED,
      payoutRef: "tr_bad_status",
      payoutRequestedAt: new Date(),
    });
    mockDb.payment.findUniqueOrThrow.mockResolvedValue(p1);
    mockRail.getPayoutStatus.mockRejectedValueOnce(
      new PaymongoResponseMismatchError("PayMongo answered without a transfer id"),
    );
    await processSettleJob({ data: { paymentId: p1.id } });

    expect(mockDb.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: PAYOUT_MANUAL_REVIEW_ACTION }),
      }),
    );
    expect(mockEnqueueSettle).not.toHaveBeenCalled();

    // 2) Deadline cancelPayout returns mismatch
    vi.clearAllMocks();
    mockDb.auditLog.findFirst.mockResolvedValue(null);
    mockDb.auditLog.create.mockResolvedValue({ id: "audit_created_2" });
    const p2 = makePayment({
      status: PaymentStatus.PAYOUT_SUBMITTED,
      payoutRef: "tr_bad_cancel",
      escrowJobId: "cc".repeat(32),
      payoutRequestedAt: new Date(),
    });
    mockDb.payment.findUniqueOrThrow.mockResolvedValue(p2);
    mockRail.getPayoutStatus.mockResolvedValueOnce({ state: "PENDING", railStatus: "pending" });
    mockEscrowService.getJob.mockResolvedValueOnce({ status: "Held", deadlineLedger: 100 });
    mockEscrowService.getLatestLedger.mockResolvedValueOnce(150);
    mockRail.cancelPayout.mockRejectedValueOnce(
      new PaymongoResponseMismatchError("PayMongo reports a failed transfer without a currency"),
    );
    await processSettleJob({ data: { paymentId: p2.id } });

    expect(mockDb.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: PAYOUT_MANUAL_REVIEW_ACTION }),
      }),
    );
    expect(mockEnqueueSettle).not.toHaveBeenCalled();
  });

  it("rejects fractional-centavo settlement amount 100.004 against quoted 100.00 without rounding", async () => {
    const p = makePayment({
      status: PaymentStatus.PAYOUT_SUBMITTED,
      payoutRef: "tr_frac_100004",
      amountPhp: dec("100.00"),
      escrowJobId: "dd".repeat(32),
      payoutRequestedAt: new Date(),
    });
    mockDb.payment.findUniqueOrThrow.mockResolvedValue(p);
    mockRail.getPayoutStatus.mockResolvedValue({
      state: "SETTLED",
      railStatus: "succeeded",
      netPhp: dec("100.004"),
    });

    const { processSettleJob, PAYOUT_MANUAL_REVIEW_ACTION } =
      await import("@/server/queue/jobs/settle");
    await processSettleJob({ data: { paymentId: p.id } });

    expect(mockEscrowService.release).not.toHaveBeenCalled();
    expect(mockApplyTransition).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      PaymentStatus.SETTLED,
      expect.anything(),
    );
    expect(mockDb.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: PAYOUT_MANUAL_REVIEW_ACTION,
          metadata: expect.objectContaining({ reason: "payout_amount_mismatch" }),
        }),
      }),
    );
  });

  it("holds a payment flagged for manual review across queued retries and late webhooks (no rail calls or transitions)", async () => {
    const p = makePayment({
      status: PaymentStatus.PAYOUT_SUBMITTED,
      payoutRef: "tr_held_for_review",
      payoutRequestedAt: new Date(),
    });
    mockDb.payment.findUniqueOrThrow.mockResolvedValue(p);
    mockDb.auditLog.findFirst.mockResolvedValueOnce({ id: "audit_manual_1" });

    const { processSettleJob } = await import("@/server/queue/jobs/settle");
    await processSettleJob({ data: { paymentId: p.id } });

    expect(mockRail.getPayoutStatus).not.toHaveBeenCalled();
    expect(mockRail.createPayout).not.toHaveBeenCalled();
    expect(mockApplyTransition).not.toHaveBeenCalled();
    expect(mockEnqueueSettle).not.toHaveBeenCalled();
  });

  it("preserves manual-review decision across a failed hold write so retry persists hold without polling PayMongo or settling", async () => {
    const p = makePayment({
      id: "pay_db_fail_retry",
      reference: "HP-DB-FAIL",
      status: PaymentStatus.PAYOUT_SUBMITTED,
      payoutRef: "tr_db_fail_1",
      amountPhp: dec("100.00"),
      payoutRequestedAt: new Date(),
    });
    mockDb.payment.findUniqueOrThrow.mockResolvedValue(p);
    // First attempt: PayMongo mismatch -> hold write fails in DB
    const { PaymongoResponseMismatchError } = await import("@/server/rails/paymongo");
    mockRail.getPayoutStatus.mockRejectedValueOnce(
      new PaymongoResponseMismatchError("missing currency"),
    );
    mockDb.auditLog.create.mockRejectedValueOnce(new Error("DB write failed"));
    mockEnqueueSettle.mockResolvedValue(undefined);

    const { processSettleJob, PAYOUT_MANUAL_REVIEW_ACTION, MANUAL_REVIEW_FAILURE_PREFIX } =
      await import("@/server/queue/jobs/settle");
    await processSettleJob({ data: { paymentId: p.id } });

    expect(mockCaptureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ step: "escalate_manual_review_persist", moneyAtRisk: true }),
    );
    expect(mockEnqueueSettle).toHaveBeenCalledWith(
      p.id,
      expect.objectContaining({
        persistManualReview: expect.objectContaining({
          reference: p.reference,
          reason: "payout_response_mismatch",
        }),
      }),
    );

    // Next attempt: even if PayMongo would now return valid SETTLED, the retry
    // carries persistManualReview and persists the hold WITHOUT polling PayMongo!
    mockRail.getPayoutStatus.mockReset();
    mockRail.getPayoutStatus.mockResolvedValue({
      state: "SETTLED",
      railStatus: "succeeded",
      netPhp: dec("100.00"),
    });
    const retryOpts = mockEnqueueSettle.mock.calls[0]![1] as {
      persistManualReview: {
        reference: string;
        reason: string;
        metadata?: Record<string, string | null>;
      };
    };
    await processSettleJob({
      data: { paymentId: p.id, persistManualReview: retryOpts.persistManualReview },
    });

    expect(mockRail.getPayoutStatus).not.toHaveBeenCalled();
    expect(mockApplyTransition).not.toHaveBeenCalled();
    expect(mockDb.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: p.id }),
        data: { failureReason: `${MANUAL_REVIEW_FAILURE_PREFIX}payout_response_mismatch` },
      }),
    );
    expect(mockDb.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: PAYOUT_MANUAL_REVIEW_ACTION,
          target: p.id,
        }),
      }),
    );
  });

  it("aborts escrow release and SETTLED transition if a manual-review hold commits after earlier checks", async () => {
    const p = makePayment({
      id: "pay_overlap_escrow",
      status: PaymentStatus.PAYOUT_SUBMITTED,
      payoutRef: "tr_overlap_1",
      amountPhp: dec("100.00"),
      escrowJobId: "ee".repeat(32),
      payoutRequestedAt: new Date(),
    });
    mockDb.payment.findUniqueOrThrow.mockResolvedValue(p);
    // Pass initial processSettleJob + markSettled pre-release check, then hold commits right before releaseEscrow's own pre-release check!
    mockDb.auditLog.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "audit_before_release" });
    mockRail.getPayoutStatus.mockResolvedValue({
      state: "SETTLED",
      railStatus: "succeeded",
      netPhp: dec("100.00"),
    });

    const { processSettleJob } = await import("@/server/queue/jobs/settle");
    await processSettleJob({ data: { paymentId: p.id } });

    expect(mockEscrowService.release).not.toHaveBeenCalled();
    expect(mockApplyTransition).not.toHaveBeenCalled();
  });

  it("blocks SETTLED commit atomically via NOT_MANUAL_REVIEW_FILTER if hold commits after last transactional read", async () => {
    const p = makePayment({
      id: "pay_overlap_tx_settle",
      status: PaymentStatus.PAYOUT_SUBMITTED,
      payoutRef: "tr_overlap_tx_1",
      amountPhp: dec("100.00"),
      escrowJobId: null,
      payoutRequestedAt: new Date(),
    });
    mockDb.payment.findUniqueOrThrow.mockResolvedValue(p);
    // Simulate another transaction stamping Payment.failureReason = manual_review:...
    // after isUnderManualReview(tx) returned false: Postgres row lock returns count: 0.
    mockDb.payment.updateMany.mockResolvedValueOnce({ count: 0 });
    mockRail.getPayoutStatus.mockResolvedValue({
      state: "SETTLED",
      railStatus: "succeeded",
      netPhp: dec("100.00"),
    });

    const { processSettleJob, NOT_MANUAL_REVIEW_FILTER } =
      await import("@/server/queue/jobs/settle");
    await processSettleJob({ data: { paymentId: p.id } });

    expect(mockDb.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: p.id,
          status: PaymentStatus.PAYOUT_SUBMITTED,
          ...NOT_MANUAL_REVIEW_FILTER,
        }),
      }),
    );
    expect(mockApplyTransition).not.toHaveBeenCalled();
  });

  it("blocks cancelAtDeadline REFUND_PENDING transition when a manual-review hold commits", async () => {
    const p = makePayment({
      id: "pay_overlap_deadline",
      status: PaymentStatus.PAYOUT_SUBMITTED,
      payoutRef: "tr_overlap_deadline",
      amountPhp: dec("100.00"),
      escrowJobId: "ff".repeat(32),
      payoutRequestedAt: new Date(),
    });
    mockDb.payment.findUniqueOrThrow.mockResolvedValue(p);
    mockRail.getPayoutStatus.mockResolvedValue({ state: "PENDING", railStatus: "processing" });
    mockEscrowService.getJob.mockResolvedValue({ status: "Held", deadlineLedger: 100 });
    mockEscrowService.getLatestLedger.mockResolvedValue(150);
    mockRail.cancelPayout.mockResolvedValue({ state: "FAILED", railStatus: "cancelled" });
    // Simulate row-level manual-review hold committed concurrently right before cancelAtDeadline's updateMany
    mockDb.payment.updateMany.mockResolvedValueOnce({ count: 0 });

    const { processSettleJob, NOT_MANUAL_REVIEW_FILTER } =
      await import("@/server/queue/jobs/settle");
    await processSettleJob({ data: { paymentId: p.id } });

    expect(mockDb.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: p.id,
          ...NOT_MANUAL_REVIEW_FILTER,
        }),
      }),
    );
    expect(mockApplyTransition).not.toHaveBeenCalled();
  });

  it("blocks handleFailure REFUND_PENDING transition atomically when a manual-review hold commits after last read", async () => {
    const p = makePayment({
      id: "pay_overlap_failure",
      status: PaymentStatus.PAYOUT_SUBMITTED,
      payoutRef: "tr_overlap_failure",
      amountPhp: dec("100.00"),
      payoutRequestedAt: new Date(),
    });
    mockDb.payment.findUniqueOrThrow.mockResolvedValue(p);
    mockRail.getPayoutStatus.mockResolvedValue({
      state: "FAILED",
      railStatus: "failed",
      failureCode: "ACCOUNT_CLOSED",
    });
    // Hold commits after isUnderManualReview(tx) -> updateMany with NOT_MANUAL_REVIEW_FILTER yields count: 0
    mockDb.payment.updateMany.mockResolvedValueOnce({ count: 0 });

    const { processSettleJob, NOT_MANUAL_REVIEW_FILTER } =
      await import("@/server/queue/jobs/settle");
    await processSettleJob({ data: { paymentId: p.id } });

    expect(mockDb.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: p.id,
          status: PaymentStatus.PAYOUT_SUBMITTED,
          ...NOT_MANUAL_REVIEW_FILTER,
        }),
      }),
    );
    expect(mockApplyTransition).not.toHaveBeenCalled();
    expect(mockEnqueueSettle).not.toHaveBeenCalled();
  });

  it("serializes two overlapping processSettleJob calls on the same payment so a committed hold blocks the second job", async () => {
    const p = makePayment({
      id: "pay_serialized_overlap",
      status: PaymentStatus.PAYOUT_SUBMITTED,
      payoutRef: "tr_serial_1",
      amountPhp: dec("100.00"),
      payoutRequestedAt: new Date(),
    });
    let holdPersisted = false;
    mockDb.payment.findUniqueOrThrow.mockImplementation(async () => ({
      ...p,
      failureReason: holdPersisted ? "manual_review:payout_response_mismatch" : null,
    }));
    mockDb.payment.findUnique.mockImplementation(async () => ({
      failureReason: holdPersisted ? "manual_review:payout_response_mismatch" : null,
    }));
    mockDb.auditLog.findFirst.mockImplementation(async () =>
      holdPersisted ? { id: "audit_serial_1" } : null,
    );
    mockDb.auditLog.create.mockImplementation(async () => {
      holdPersisted = true;
      return { id: "audit_serial_1" };
    });

    const { PaymongoResponseMismatchError } = await import("@/server/rails/paymongo");
    // Job 1 takes 20ms and escalates a mismatch; Job 2 starts concurrently and would otherwise see SETTLED.
    mockRail.getPayoutStatus
      .mockImplementationOnce(async () => {
        await new Promise((r) => setTimeout(r, 20));
        throw new PaymongoResponseMismatchError("mismatch");
      })
      .mockResolvedValueOnce({
        state: "SETTLED",
        railStatus: "succeeded",
        netPhp: dec("100.00"),
      });

    const { processSettleJob } = await import("@/server/queue/jobs/settle");
    await Promise.all([
      processSettleJob({ data: { paymentId: p.id } }),
      processSettleJob({ data: { paymentId: p.id } }),
    ]);

    // Job 2 waited for Job 1, saw the persisted hold, and NEVER polled PayMongo or settled!
    expect(mockRail.getPayoutStatus).toHaveBeenCalledTimes(1);
    expect(mockApplyTransition).not.toHaveBeenCalled();
  });

  it("keeps rescheduling persistManualReview without throwing when Postgres stays down (>35s outage)", async () => {
    const { processSettleJob } = await import("@/server/queue/jobs/settle");
    // Simulate Postgres completely down: BOTH loadPayment and auditLog.create reject!
    mockDb.payment.findUniqueOrThrow.mockRejectedValue(new Error("Postgres unreachable"));
    mockDb.auditLog.create.mockRejectedValueOnce(new Error("Postgres unreachable"));
    mockEnqueueSettle.mockResolvedValue(undefined);

    // Must NOT throw (so BullMQ never exhausts its 5 attempts) and must NOT call loadPayment!
    await expect(
      processSettleJob({
        data: {
          paymentId: "pay_outage_long",
          persistManualReview: {
            reference: "HP-OUTAGE-1",
            reason: "payout_response_mismatch",
            metadata: { step: "check_payout" },
          },
        },
      }),
    ).resolves.toBeUndefined();

    expect(mockDb.payment.findUniqueOrThrow).not.toHaveBeenCalled();
    expect(mockRail.getPayoutStatus).not.toHaveBeenCalled();
    expect(mockEnqueueSettle).toHaveBeenCalledWith(
      "pay_outage_long",
      expect.objectContaining({
        persistManualReview: expect.objectContaining({
          reference: "HP-OUTAGE-1",
          reason: "payout_response_mismatch",
        }),
      }),
    );
    expect(mockSetPendingManualReviewHold).toHaveBeenCalledWith(
      "pay_outage_long",
      expect.objectContaining({ reference: "HP-OUTAGE-1", reason: "payout_response_mismatch" }),
    );
  });

  it("blocks another worker replica from settling via shared Redis pending hold after Worker A fails DB hold write", async () => {
    const p = makePayment({
      id: "pay_cross_worker_hold",
      reference: "HP-XWORKER-1",
      status: PaymentStatus.PAYOUT_SUBMITTED,
      payoutRef: "tr_xworker_1",
      amountPhp: dec("100.00"),
      payoutRequestedAt: new Date(),
    });
    // Simulate Worker A failing to write to DB and writing the shared Redis pending hold
    mockRedisPendingHolds.set(p.id, {
      reference: p.reference,
      reason: "payout_response_mismatch",
      metadata: { payoutRef: p.payoutRef },
    });
    // Now Worker B (fresh process, empty local map!) receives an ordinary { paymentId } job
    // while Postgres is back up and PayMongo would return SETTLED.
    mockDb.payment.findUniqueOrThrow.mockResolvedValue(p);
    mockRail.getPayoutStatus.mockResolvedValue({
      state: "SETTLED",
      railStatus: "succeeded",
      netPhp: dec("100.00"),
    });

    const { processSettleJob, PAYOUT_MANUAL_REVIEW_ACTION } =
      await import("@/server/queue/jobs/settle");
    await processSettleJob({ data: { paymentId: p.id } });

    expect(mockRail.getPayoutStatus).not.toHaveBeenCalled();
    expect(mockApplyTransition).not.toHaveBeenCalled();
    expect(mockDb.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: PAYOUT_MANUAL_REVIEW_ACTION,
          target: p.id,
        }),
      }),
    );
    expect(mockClearPendingManualReviewHold).toHaveBeenCalledWith(p.id);
  });

  it("defers persistManualReview and escalatePayoutManualReview when another worker holds the distributed Redis payment lock", async () => {
    const paymentId = "pay_locked_by_worker_a";
    // Worker A currently holds the distributed Redis lock (e.g. mid escrow.release)
    mockRedisLocks.add(paymentId);
    mockEnqueueSettle.mockResolvedValue(undefined);

    const { processSettleJob, escalatePayoutManualReview } =
      await import("@/server/queue/jobs/settle");

    // Attempt 1: persistManualReview job on Worker B must NOT bypass the Redis lock or write to Postgres
    await processSettleJob({
      data: {
        paymentId,
        persistManualReview: {
          reference: "HP-LOCKED-1",
          reason: "payout_response_mismatch",
        },
      },
    });
    expect(mockDb.auditLog.create).not.toHaveBeenCalled();
    expect(mockDb.payment.updateMany).not.toHaveBeenCalled();
    expect(mockEnqueueSettle).toHaveBeenCalledWith(
      paymentId,
      expect.objectContaining({
        persistManualReview: expect.objectContaining({
          reference: "HP-LOCKED-1",
          reason: "payout_response_mismatch",
        }),
      }),
    );

    // Attempt 2: reconcile calling escalatePayoutManualReview directly also respects the Redis lock
    mockEnqueueSettle.mockClear();
    const saved = await escalatePayoutManualReview(
      { id: paymentId, reference: "HP-LOCKED-1" },
      "payout_response_mismatch",
    );
    expect(saved).toBe(false);
    expect(mockDb.auditLog.create).not.toHaveBeenCalled();
    expect(mockEnqueueSettle).toHaveBeenCalledWith(
      paymentId,
      expect.objectContaining({
        persistManualReview: expect.objectContaining({
          reference: "HP-LOCKED-1",
          reason: "payout_response_mismatch",
        }),
      }),
    );
  });

  it("fails closed when Redis rejects acquirePaymentLock and aborts escrow.release when lock lease is lost", async () => {
    const p = makePayment({
      id: "pay_lock_err_and_lease",
      status: PaymentStatus.PAYOUT_SUBMITTED,
      payoutRef: "tr_lease_1",
      amountPhp: dec("100.00"),
      escrowJobId: "cc".repeat(32),
      payoutRequestedAt: new Date(),
    });
    mockDb.payment.findUniqueOrThrow.mockResolvedValue(p);
    mockEnqueueSettle.mockResolvedValue(undefined);

    // Case 1: Redis throws on acquirePaymentLock -> fails closed (no rail call, no DB write, reschedules)
    mockAcquirePaymentLock.mockRejectedValueOnce(new Error("Redis ECONNREFUSED"));
    const { processSettleJob } = await import("@/server/queue/jobs/settle");
    await processSettleJob({ data: { paymentId: p.id } });
    expect(mockRail.getPayoutStatus).not.toHaveBeenCalled();
    expect(mockEscrowService.release).not.toHaveBeenCalled();
    expect(mockEnqueueSettle).toHaveBeenCalledWith(p.id, expect.any(Object));

    // Case 2: Lock acquired, PayMongo returns SETTLED, but lease expired before escrow.release -> assertHeld() is false -> aborts release!
    mockRail.getPayoutStatus.mockResolvedValueOnce({
      state: "SETTLED",
      railStatus: "succeeded",
      netPhp: dec("100.00"),
    });
    mockLockAssertHeld.mockResolvedValueOnce(false);
    await processSettleJob({ data: { paymentId: p.id } });
    expect(mockEscrowService.release).not.toHaveBeenCalled();
    expect(mockApplyTransition).not.toHaveBeenCalled();
  });

  it("sends no deposit, and takes its mark back, when the lock was lost while getting ready", async () => {
    vi.stubEnv("ESCROW_ENABLED", "true");
    const p = makePayment({
      id: "pay_deposit_lease",
      status: PaymentStatus.AUTHORIZED,
      stellarTxHash: null,
      payer: { id: "payer_1", wallet: { id: "wal_1", encryptedSecret: "enc" } },
    });
    mockDb.payment.findUniqueOrThrow.mockResolvedValue(p);
    mockLockAssertHeld.mockResolvedValue(false);
    const { processSettleJob } = await import("@/server/queue/jobs/settle");
    await processSettleJob({ data: { paymentId: p.id } });
    vi.unstubAllEnvs();
    expect(mockEscrowService.deposit).not.toHaveBeenCalled();
    expect(mockApplyTransition).not.toHaveBeenCalled();
    const marks = mockDb.payment.updateMany.mock.calls.map(([q]) => q.data.escrowJobId);
    expect(marks).toEqual([expect.any(String), null]);
    expect(mockEnqueueSettle).toHaveBeenCalledWith(p.id, { delayMs: expect.any(Number) });
  });

  it("retains the distributed Redis lock (does not release early) when Postgres fails AND Redis rejects pending-hold write", async () => {
    const p = makePayment({
      id: "pay_dual_store_fail",
      reference: "HP-DUAL-1",
      status: PaymentStatus.PAYOUT_SUBMITTED,
      payoutRef: "tr_dual_1",
      amountPhp: dec("100.00"),
      payoutRequestedAt: new Date(),
    });
    mockDb.payment.findUniqueOrThrow.mockResolvedValue(p);
    const { PaymongoResponseMismatchError } = await import("@/server/rails/paymongo");
    mockRail.getPayoutStatus.mockRejectedValueOnce(
      new PaymongoResponseMismatchError("missing currency"),
    );
    // Postgres down + Redis rejects setPendingManualReviewHold (both attempts)
    mockDb.auditLog.create.mockRejectedValueOnce(new Error("Postgres down"));
    mockSetPendingManualReviewHold
      .mockRejectedValueOnce(new Error("Redis SET rejected"))
      .mockRejectedValueOnce(new Error("Redis SET rejected"));
    mockEnqueueSettle.mockResolvedValue(undefined);

    const { processSettleJob } = await import("@/server/queue/jobs/settle");
    await processSettleJob({ data: { paymentId: p.id } });

    // Worker A did NOT release the Redis lock early -> key stays locked in Redis!
    expect(mockLockStopRenewal).toHaveBeenCalledWith(p.id);
    expect(mockRedisLocks.has(p.id)).toBe(true);

    // Worker B attempting an ordinary settle job right after Postgres recovers is BLOCKED by the retained lock!
    mockRail.getPayoutStatus.mockReset();
    mockRail.getPayoutStatus.mockResolvedValue({
      state: "SETTLED",
      railStatus: "succeeded",
      netPhp: dec("100.00"),
    });
    await processSettleJob({ data: { paymentId: p.id } });
    expect(mockRail.getPayoutStatus).not.toHaveBeenCalled();
    expect(mockApplyTransition).not.toHaveBeenCalled();
  });
});
