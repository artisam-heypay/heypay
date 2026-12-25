import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRedisSet, mockRedisGet, mockRedisDel, mockRedisEval, mockQueueAdd, mockQueueGetJob } =
  vi.hoisted(() => ({
    mockRedisSet: vi.fn(),
    mockRedisGet: vi.fn(),
    mockRedisDel: vi.fn(),
    mockRedisEval: vi.fn(),
    mockQueueAdd: vi.fn(),
    mockQueueGetJob: vi.fn(),
  }));

vi.mock("bullmq", () => ({
  Queue: vi.fn().mockImplementation(function (name: string) {
    return {
      name,
      add: mockQueueAdd,
      getJob: mockQueueGetJob,
      close: vi.fn(async () => {}),
    };
  }),
}));

vi.mock("ioredis", () => ({
  default: vi.fn().mockImplementation(function () {
    return {
      set: mockRedisSet,
      get: mockRedisGet,
      del: mockRedisDel,
      eval: mockRedisEval,
      quit: vi.fn(async () => {}),
    };
  }),
}));

vi.mock("@/server/db", () => ({
  db: { payment: { findUnique: vi.fn() } },
}));

describe("queues payment lock lease & manual-review hold fallback (#276)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRedisSet.mockResolvedValue("OK");
    mockRedisGet.mockResolvedValue(null);
    mockRedisDel.mockResolvedValue(1);
    mockRedisEval.mockResolvedValue(1);
    mockQueueAdd.mockResolvedValue(undefined);
    mockQueueGetJob.mockResolvedValue(undefined);
  });

  it("rejects assertHeld() when a delayed Redis renewal response arrives after the TTL elapsed", async () => {
    vi.useFakeTimers();
    try {
      const { acquirePaymentLock } = await import("@/server/queue/queues");
      const handle = await acquirePaymentLock("pay_delayed_redis", 1_000);
      expect(handle).not.toBeNull();

      // Simulate a Redis round-trip delayed past the 1_000ms TTL before returning 1
      mockRedisEval.mockImplementationOnce(async () => {
        vi.advanceTimersByTime(1_200);
        return 1;
      });

      const stillHeld = await handle!.assertHeld();
      expect(stillHeld).toBe(false);
      await handle!.release();
    } finally {
      vi.useRealTimers();
    }
  });

  it("finds a pending manual-review hold in an active BullMQ retry slot when the Redis key is missing", async () => {
    const { getPendingManualReviewHold } = await import("@/server/queue/queues");
    mockRedisGet.mockResolvedValueOnce(null);
    mockQueueGetJob.mockResolvedValueOnce({
      getState: async () => "active",
      data: {
        paymentId: "pay_active_slot",
        persistManualReview: {
          reference: "HP-ACTIVE-SLOT",
          reason: "payout_response_mismatch",
        },
      },
    });

    const found = await getPendingManualReviewHold("pay_active_slot");
    expect(found).toEqual({
      reference: "HP-ACTIVE-SLOT",
      reason: "payout_response_mismatch",
      metadata: undefined,
    });
  });

  it("schedules persistManualReview into indexed slot -2 when slots -0 and -1 are active, and getPendingManualReviewHold still finds it after -0 and -1 complete", async () => {
    const { enqueueSettle, getPendingManualReviewHold } = await import("@/server/queue/queues");
    const { db } = await import("@/server/db");
    const jobs = new Map<string, { state: string; data: unknown }>();
    jobs.set("pay_slot_2-manual-review-0", { state: "active", data: {} });
    jobs.set("pay_slot_2-manual-review-1", { state: "active", data: {} });
    mockQueueGetJob.mockImplementation(async (id: string) => {
      const j = jobs.get(id);
      if (!j) return undefined;
      return {
        getState: async () => j.state,
        remove: async () => {
          jobs.delete(id);
        },
        data: j.data,
      };
    });
    mockQueueAdd.mockImplementation(
      async (_name: string, data: unknown, opts: { jobId: string }) => {
        jobs.set(opts.jobId, { state: "delayed", data });
      },
    );

    await enqueueSettle("pay_slot_2", {
      delayMs: 5_000,
      persistManualReview: { reference: "HP-SLOT-2", reason: "payout_response_mismatch" },
    });

    expect(db.payment.findUnique).not.toHaveBeenCalled();
    expect(mockQueueAdd).toHaveBeenCalledWith(
      "settle",
      {
        paymentId: "pay_slot_2",
        persistManualReview: { reference: "HP-SLOT-2", reason: "payout_response_mismatch" },
      },
      { jobId: "pay_slot_2-manual-review-2", delay: 5_000 },
    );

    // Now slots 0 and 1 complete while slot 2 stays delayed and Redis key is missing
    jobs.set("pay_slot_2-manual-review-0", { state: "completed", data: {} });
    jobs.set("pay_slot_2-manual-review-1", { state: "completed", data: {} });
    mockRedisGet.mockResolvedValueOnce(null);

    const found = await getPendingManualReviewHold("pay_slot_2");
    expect(found).toEqual({
      reference: "HP-SLOT-2",
      reason: "payout_response_mismatch",
      metadata: undefined,
    });
  });

  it("finds a delayed retry in slot 4 even when earlier slot 3 was pruned", async () => {
    const { getPendingManualReviewHold } = await import("@/server/queue/queues");
    mockRedisGet.mockResolvedValueOnce(null);
    mockQueueGetJob.mockImplementation(async (id: string) => {
      if (id === "pay_sparse-manual-review-4") {
        return {
          getState: async () => "delayed",
          data: {
            paymentId: "pay_sparse",
            persistManualReview: {
              reference: "HP-SPARSE-4",
              reason: "payout_response_mismatch",
            },
          },
        };
      }
      return undefined;
    });

    const found = await getPendingManualReviewHold("pay_sparse");
    expect(found).toEqual({
      reference: "HP-SPARSE-4",
      reason: "payout_response_mismatch",
      metadata: undefined,
    });
  });

  it("bounds setPendingManualReviewHold against a hung/disconnected Redis socket", async () => {
    vi.useFakeTimers();
    try {
      const { setPendingManualReviewHold } = await import("@/server/queue/queues");
      // Simulate a disconnected Redis socket whose SET promise never resolves
      mockRedisSet.mockReturnValueOnce(new Promise(() => {}));

      const pending = setPendingManualReviewHold("pay_hung_redis", {
        reference: "HP-HUNG-1",
        reason: "payout_response_mismatch",
      });
      const assertion = expect(pending).rejects.toThrow(/timed out/);
      await vi.advanceTimersByTimeAsync(3_100);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a queued retry of a hold", () => {
  it.each([
    ["older", "2026-12-22T01:00:00.000Z", 1],
    ["newer", "2026-12-22T03:00:00.000Z", 0],
  ])(
    "that is %s than the hold to queue (decided %s) is replaced %i times",
    async (_age, decidedAt, added) => {
      vi.clearAllMocks();
      const queued = {
        getState: async () => "delayed",
        remove: vi.fn(async () => {}),
        data: {
          paymentId: "pay_2",
          persistManualReview: { reference: "R", reason: "a", decidedAt },
        },
      };
      mockQueueGetJob.mockResolvedValue(queued);
      const hold = { reference: "R", reason: "b", decidedAt: "2026-12-22T02:00:00.000Z" };
      const { enqueueSettle } = await import("@/server/queue/queues");
      await enqueueSettle("pay_2", { delayMs: 5_000, persistManualReview: hold });
      expect(queued.remove).toHaveBeenCalledTimes(added);
      expect(mockQueueAdd).toHaveBeenCalledTimes(added);
    },
  );
});

describe("clearPendingManualReviewHold", () => {
  it("drops the queued retries too, and goes on past one that is running", async () => {
    vi.clearAllMocks();
    mockRedisDel.mockResolvedValue(1);
    const running = { remove: vi.fn().mockRejectedValue(new Error("job is locked")) };
    const waiting = { remove: vi.fn().mockResolvedValue(undefined) };
    const jobs: Record<string, unknown> = {
      "pay_1-manual-review-0": running,
      "pay_1-manual-review-3": waiting,
    };
    mockQueueGetJob.mockImplementation(async (id: string) => jobs[id]);
    const { clearPendingManualReviewHold } = await import("@/server/queue/queues");
    await clearPendingManualReviewHold("pay_1");
    expect(mockRedisDel).toHaveBeenCalledWith("heypay:manual-review-hold:pay_1");
    expect(waiting.remove).toHaveBeenCalled();
  });
});
