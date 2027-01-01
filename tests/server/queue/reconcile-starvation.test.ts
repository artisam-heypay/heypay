import { beforeEach, describe, expect, it, vi } from "vitest";
import { PaymentStatus } from "@/generated/prisma/client";

const mockDb = {
  custodialWallet: { findMany: vi.fn() },
  auditLog: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
  payment: { findMany: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
  $transaction: vi.fn(),
};

const mockEnqueueSettle = vi.fn();
const mockAudit = vi.fn();

vi.mock("@/server/db", () => ({ db: mockDb }));
const mockAcquirePaymentLock = vi.fn<
  () => Promise<{
    release: () => Promise<void>;
    stopRenewalWithoutRelease: () => void;
    assertHeld: () => Promise<boolean>;
  } | null>
>(async () => ({
  release: async () => {},
  stopRenewalWithoutRelease: () => {},
  assertHeld: async () => true,
}));

vi.mock("@/server/queue/queues", () => ({
  enqueueSettle: mockEnqueueSettle,
  acquirePaymentLock: mockAcquirePaymentLock,
  setPendingManualReviewHold: vi.fn(async () => {}),
  getPendingManualReviewHold: vi.fn(async () => null),
  clearPendingManualReviewHold: vi.fn(async () => {}),
}));
vi.mock("@/server/auth/audit", () => ({ audit: mockAudit }));
vi.mock("@/server/payer/swap", () => ({
  resolveUnconfirmedSwaps: vi.fn().mockResolvedValue({ checked: 0, resolved: 0 }),
}));
vi.mock("@/server/payer/send", () => ({
  resolveUnconfirmedTransfers: vi.fn().mockResolvedValue({ checked: 0, resolved: 0 }),
}));
vi.mock("@/server/wallet/unread-fees", () => ({
  resolveUnreadFees: vi.fn().mockResolvedValue({ checked: 0, resolved: 0 }),
}));
const mockGetPayoutStatus = vi.fn();

vi.mock("@/server/rails/qr", () => ({
  payoutRailFor: () => ({ getPayoutStatus: mockGetPayoutStatus }),
}));
vi.mock("@/server/stellar/wallet", () => ({
  walletService: { getBalances: vi.fn() },
}));
const mockCaptureException = vi.fn();
vi.mock("@/server/observability/error-tracking", () => ({
  captureException: mockCaptureException,
}));

describe("reconcile manual-review starvation & cutoff guard (#276)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDb.custodialWallet.findMany.mockResolvedValue([]);
    mockDb.auditLog.findFirst.mockResolvedValue(null);
    mockDb.auditLog.create.mockResolvedValue({ id: "audit_rec_1" });
    mockDb.payment.findUnique.mockResolvedValue({ failureReason: null });
    mockDb.payment.updateMany.mockResolvedValue({ count: 1 });
    mockDb.$transaction.mockImplementation(async (fn: (tx: typeof mockDb) => Promise<unknown>) =>
      fn(mockDb),
    );
  });

  it("escalates expired un-escalated STELLAR_CONFIRMED rows (no payoutRef), excludes manual-review rows, and keeps rows with saved payoutRef resumable", async () => {
    const manualIds = Array.from({ length: 50 }, (_, i) => ({ target: `pay_manual_${i}` }));
    const expiredAt = new Date(Date.now() - 25 * 60 * 60_000);
    mockDb.auditLog.findMany.mockResolvedValue(manualIds);
    // Fresh re-read inside the payment lock confirms row is still expired STELLAR_CONFIRMED with no payoutRef
    mockDb.payment.findUnique.mockResolvedValueOnce({
      id: "pay_expired_orphaned",
      reference: "HP-EXPIRED-1",
      status: PaymentStatus.STELLAR_CONFIRMED,
      payoutRef: null,
      payoutRequestedAt: expiredAt,
      failureReason: null,
    });
    // First payment.findMany: expired un-escalated rows with payoutRef: null
    mockDb.payment.findMany
      .mockResolvedValueOnce([
        {
          id: "pay_expired_orphaned",
          reference: "HP-EXPIRED-1",
          payoutRequestedAt: expiredAt,
        },
      ])
      // Second payment.findMany: normal stale sweep (includes expired row WITH saved payoutRef)
      .mockResolvedValueOnce([
        {
          id: "pay_has_ref_old",
          reference: "HP-OLD-WITH-REF",
          status: PaymentStatus.STELLAR_CONFIRMED,
          asset: "USDC",
          merchantId: "m1",
          payoutRef: "tr_saved_before_outage",
          escrowJobId: null,
        },
        {
          id: "pay_healthy_51",
          reference: "HP-HEALTHY-51",
          status: PaymentStatus.STELLAR_CONFIRMED,
          asset: "USDC",
          merchantId: "m1",
          payoutRef: null,
          escrowJobId: null,
        },
      ]);

    const { processReconcileJob } = await import("@/server/queue/jobs/reconcile");
    const { PAYOUT_MANUAL_REVIEW_ACTION } = await import("@/server/queue/jobs/settle");
    const res = await processReconcileJob();

    // Expired orphaned row was escalated once with PAYOUT_MANUAL_REVIEW_ACTION
    expect(mockDb.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: PAYOUT_MANUAL_REVIEW_ACTION,
          target: "pay_expired_orphaned",
        }),
      }),
    );

    // Second query excluded the 50 prior manual IDs + newly escalated pay_expired_orphaned,
    // AND explicitly allowed STELLAR_CONFIRMED rows with payoutRef: { not: null }.
    const secondQueryWhere = mockDb.payment.findMany.mock.calls[1]![0].where;
    expect(secondQueryWhere.id.notIn).toContain("pay_manual_0");
    expect(secondQueryWhere.id.notIn).toContain("pay_expired_orphaned");
    const confirmedClause = secondQueryWhere.OR.find(
      (c: { status?: PaymentStatus }) => c.status === PaymentStatus.STELLAR_CONFIRMED,
    );
    expect(confirmedClause.OR).toContainEqual({ payoutRef: { not: null } });

    expect(res.paymentsChecked).toBe(2);
    expect(res.paymentDrift).toBe(2);
    expect(mockEnqueueSettle).toHaveBeenCalledWith("pay_has_ref_old");
    expect(mockEnqueueSettle).toHaveBeenCalledWith("pay_healthy_51");
  });

  it("escalates PAYOUT_SUBMITTED rows to manual review when getPayoutStatus throws PaymongoResponseMismatchError", async () => {
    const { PaymongoResponseMismatchError } = await import("@/server/rails/paymongo");
    const { processReconcileJob } = await import("@/server/queue/jobs/reconcile");
    const { PAYOUT_MANUAL_REVIEW_ACTION } = await import("@/server/queue/jobs/settle");

    mockDb.auditLog.findMany.mockResolvedValue([]);
    mockDb.payment.findMany
      .mockResolvedValueOnce([]) // no expired un-escalated rows
      .mockResolvedValueOnce([
        {
          id: "pay_mismatch_1",
          reference: "HP-MISMATCH-1",
          status: PaymentStatus.PAYOUT_SUBMITTED,
          asset: "USDC",
          merchantId: "m1",
          payoutRef: "tr_bad_1",
          escrowJobId: null,
        },
      ]);
    mockGetPayoutStatus.mockRejectedValueOnce(
      new PaymongoResponseMismatchError("PayMongo answered without a transfer id"),
    );

    await processReconcileJob();

    expect(mockDb.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: PAYOUT_MANUAL_REVIEW_ACTION,
          target: "pay_mismatch_1",
        }),
      }),
    );
    expect(mockEnqueueSettle).not.toHaveBeenCalled();
  });

  it("skips a payment on reconcile sweep when another worker already holds its distributed lock (no out-of-band poll or deferred hold)", async () => {
    mockDb.auditLog.findMany.mockResolvedValue([]);
    mockDb.payment.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      {
        id: "pay_active_elsewhere",
        reference: "HP-ACTIVE-1",
        status: PaymentStatus.PAYOUT_SUBMITTED,
        asset: "USDC",
        merchantId: "m1",
        payoutRef: "tr_active_1",
        escrowJobId: null,
      },
    ]);
    mockAcquirePaymentLock.mockResolvedValueOnce(null);

    const { processReconcileJob } = await import("@/server/queue/jobs/reconcile");
    await processReconcileJob();

    expect(mockGetPayoutStatus).not.toHaveBeenCalled();
    expect(mockDb.auditLog.create).not.toHaveBeenCalled();
    expect(mockEnqueueSettle).not.toHaveBeenCalled();
  });

  it("re-checks expired row inside the lock and skips escalation if another worker already saved payoutRef / moved to PAYOUT_SUBMITTED", async () => {
    const expiredAt = new Date(Date.now() - 25 * 60 * 60_000);
    mockDb.auditLog.findMany.mockResolvedValue([]);
    mockDb.payment.findMany
      .mockResolvedValueOnce([
        {
          id: "pay_advanced_before_lock",
          reference: "HP-ADV-1",
          payoutRequestedAt: expiredAt,
        },
      ])
      .mockResolvedValueOnce([]);
    // Fresh DB read inside tryWithPaymentLock sees worker already advanced the payment!
    mockDb.payment.findUnique.mockResolvedValueOnce({
      id: "pay_advanced_before_lock",
      reference: "HP-ADV-1",
      status: PaymentStatus.PAYOUT_SUBMITTED,
      payoutRef: "tr_saved_in_meantime",
      payoutRequestedAt: expiredAt,
      failureReason: null,
    });

    const { processReconcileJob } = await import("@/server/queue/jobs/reconcile");
    await processReconcileJob();

    expect(mockDb.auditLog.create).not.toHaveBeenCalled();
    expect(mockDb.payment.updateMany).not.toHaveBeenCalled();
  });

  it("raises exactly one alert when a payout stays pending past 20 minutes and keeps polling without resending or refunding", async () => {
    const { PAYOUT_PENDING_TOO_LONG_ACTION } = await import("@/lib/payment-status");
    const stuckAt = new Date(Date.now() - 25 * 60_000);
    mockDb.auditLog.findMany.mockResolvedValue([]);
    mockGetPayoutStatus.mockResolvedValue({ state: "PENDING" });
    const stuckPayment = {
      id: "pay_stuck_25m",
      reference: "TXN-STUCK25",
      status: PaymentStatus.PAYOUT_SUBMITTED,
      asset: "XLM",
      merchantId: "m1",
      payoutRef: "tr_paymongo_stuck_25m",
      payoutRequestedAt: stuckAt,
      updatedAt: stuckAt,
      amountPhp: { toFixed: () => "20.00" },
      escrowJobId: null,
    };

    // First run: no prior alert -> raises exactly one audit + error-tracking alert, no settle/refund
    mockDb.payment.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([stuckPayment]);
    mockDb.auditLog.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(null);

    const { processReconcileJob } = await import("@/server/queue/jobs/reconcile");
    const first = await processReconcileJob();

    expect(first.paymentsChecked).toBe(1);
    expect(first.paymentDrift).toBe(0);
    expect(mockEnqueueSettle).not.toHaveBeenCalled();
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: PAYOUT_PENDING_TOO_LONG_ACTION,
        target: "pay_stuck_25m",
        metadata: expect.objectContaining({
          reference: "TXN-STUCK25",
          payoutRef: "tr_paymongo_stuck_25m",
        }),
      }),
    );
    expect(mockCaptureException).toHaveBeenCalledTimes(1);

    // Second run while still pending: existing alert found -> no duplicate alert
    mockAudit.mockClear();
    mockCaptureException.mockClear();
    mockDb.payment.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([stuckPayment]);
    mockDb.auditLog.findFirst
      .mockResolvedValueOnce(null) // isPaymentUnderManualReview
      .mockResolvedValueOnce({ id: "audit_existing_alert" }); // existing 20-min alert

    await processReconcileJob();
    expect(mockAudit).not.toHaveBeenCalled();
    expect(mockCaptureException).not.toHaveBeenCalled();
    expect(mockEnqueueSettle).not.toHaveBeenCalled();
  });

  it("does not raise the 20-minute alert when a pending payout is younger than 20 minutes", async () => {
    const recentAt = new Date(Date.now() - 5 * 60_000);
    mockDb.auditLog.findMany.mockResolvedValue([]);
    mockGetPayoutStatus.mockResolvedValue({ state: "PENDING" });
    mockDb.payment.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      {
        id: "pay_pending_5m",
        reference: "TXN-PEND5",
        status: PaymentStatus.PAYOUT_SUBMITTED,
        asset: "XLM",
        merchantId: "m1",
        payoutRef: "tr_paymongo_5m",
        payoutRequestedAt: recentAt,
        updatedAt: recentAt,
        amountPhp: { toFixed: () => "20.00" },
        escrowJobId: null,
      },
    ]);

    const { processReconcileJob } = await import("@/server/queue/jobs/reconcile");
    await processReconcileJob();

    expect(mockAudit).not.toHaveBeenCalled();
    expect(mockCaptureException).not.toHaveBeenCalled();
    expect(mockEnqueueSettle).not.toHaveBeenCalled();
  });
});
