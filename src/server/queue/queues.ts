// src/server/queue/queues.ts
import "server-only";
import crypto from "node:crypto";
import { Queue } from "bullmq";
import IORedis from "ioredis";
import { db } from "@/server/db";

export interface ManualReviewPersistPayload {
  reference: string;
  reason: string;
  metadata?: Record<string, string | number | boolean | null | undefined>;
  /** When the hold was decided (ISO). An admin's later answer outranks it. */
  decidedAt?: string;
}

export interface SettleJobData {
  paymentId: string;
  persistManualReview?: ManualReviewPersistPayload;
}

export interface MerchantPaidEmailJobData {
  paymentId: string;
}

export interface DeliverWebhookJobData {
  deliveryId: string;
}

export const QUEUE_NAMES = {
  settle: "settle",
  depositPoll: "deposit-poll",
  reconcile: "reconcile",
  walletActivate: "wallet-activate",
  merchantPaidEmail: "merchant-paid-email",
  merchantWebhooks: "merchant-webhooks",
} as const;

// BullMQ requires maxRetriesPerRequest: null on the shared connection.
export const bullConnection = new IORedis(process.env.REDIS_URL ?? "redis://localhost:6379", {
  maxRetriesPerRequest: null,
});

const defaultJobOpts = {
  attempts: 5,
  backoff: { type: "exponential" as const, delay: 2_000 },
  removeOnComplete: 1_000,
  removeOnFail: 5_000,
};

export const settleQueue = new Queue(QUEUE_NAMES.settle, {
  connection: bullConnection,
  defaultJobOptions: defaultJobOpts,
});
export const depositPollQueue = new Queue(QUEUE_NAMES.depositPoll, {
  connection: bullConnection,
  defaultJobOptions: defaultJobOpts,
});
export const reconcileQueue = new Queue(QUEUE_NAMES.reconcile, {
  connection: bullConnection,
  defaultJobOptions: defaultJobOpts,
});
export const walletActivateQueue = new Queue(QUEUE_NAMES.walletActivate, {
  connection: bullConnection,
  defaultJobOptions: defaultJobOpts,
});

export const merchantPaidEmailQueue = new Queue(QUEUE_NAMES.merchantPaidEmail, {
  connection: bullConnection,
  // Ten tries take 17 minutes. The usual five are over in 30 seconds, and nothing looks
  // at a settled payment again. Must stay under the 30 minutes Brevo remembers a key.
  defaultJobOptions: { ...defaultJobOpts, attempts: 10 },
});

export const merchantWebhooksQueue = new Queue(QUEUE_NAMES.merchantWebhooks, {
  connection: bullConnection,
  // Tried once: the delivery row says when to try again. A finished job is dropped
  // at once, because BullMQ would take no new job with the same id.
  defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: true },
});

export interface PaymentLockHandle {
  /** Stops TTL renewal and releases the lock in Redis via token-checked Lua CAS. */
  release: () => Promise<void>;
  /** Stops TTL renewal without deleting the lock key (fail-safe when hold persistence fails). */
  stopRenewalWithoutRelease: () => void;
  /** Verifies and extends the lock in Redis right now; returns false if lost, expired, or errored. */
  assertHeld: () => Promise<boolean>;
}

const MAX_MANUAL_REVIEW_SLOTS = 32;
const REDIS_HOLD_CMD_TIMEOUT_MS = Number(process.env.REDIS_HOLD_CMD_TIMEOUT_MS ?? 3_000);

const manualReviewSlotId = (paymentId: string, index: number) =>
  `${paymentId}-manual-review-${index}`;

/**
 * Bounds a Redis/BullMQ command against `bullConnection` (which must keep
 * `maxRetriesPerRequest: null` for BullMQ) so a disconnected Redis socket
 * can never hang manual-review escalation, alert delivery or a health check indefinitely.
 */
export function withCommandTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  // Suppress unhandled rejection if the underlying Redis promise rejects after timeout.
  promise.catch(() => {});
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);
    timer.unref?.();
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export async function enqueueSettle(
  paymentId: string,
  opts: { delayMs?: number; persistManualReview?: ManualReviewPersistPayload } = {},
): Promise<void> {
  if (opts.persistManualReview) {
    // Dedicated hold-persistence retry: does NOT require reading Postgres (which
    // may be transiently down when the initial hold write failed), preserves
    // the manual-review decision inside the BullMQ job payload, and uses
    // indexed deterministic slots (`-0`, `-1`, ...) so `getPendingManualReviewHold`
    // can ALWAYS find any queued retry without unindexed timestamped IDs.
    const delayMs = opts.delayMs ?? 0;
    const enqueueToSlot = async (): Promise<void> => {
      for (let i = 0; i < MAX_MANUAL_REVIEW_SLOTS; i++) {
        const candidateId = manualReviewSlotId(paymentId, i);
        const existing = await settleQueue.getJob(candidateId);
        if (!existing) {
          await settleQueue.add(
            "settle",
            { paymentId, persistManualReview: opts.persistManualReview },
            { jobId: candidateId, delay: delayMs },
          );
          return;
        }
        const state = await existing.getState();
        if (state === "waiting" || state === "delayed") {
          // A retry is queued already. It is replaced when this hold was decided later:
          // an admin may have answered the older one.
          const queued = (existing.data as SettleJobData).persistManualReview?.decidedAt ?? "";
          if (queued >= (opts.persistManualReview!.decidedAt ?? "")) return;
        }
        if (state === "active") continue; // currently running; schedule into the next indexed slot
        await existing.remove();
        await settleQueue.add(
          "settle",
          { paymentId, persistManualReview: opts.persistManualReview },
          { jobId: candidateId, delay: delayMs },
        );
        return;
      }
      throw new Error(`All ${MAX_MANUAL_REVIEW_SLOTS} manual-review retry slots are active`);
    };
    await withCommandTimeout(
      enqueueToSlot(),
      REDIS_HOLD_CMD_TIMEOUT_MS,
      "enqueueSettle(persistManualReview)",
    );
    return;
  }

  const payment = await db.payment.findUnique({
    where: { id: paymentId },
    select: { status: true },
  });
  if (!payment) return;
  // Separator is "-" not ":" — BullMQ forbids ":" in a custom jobId (its internal key delimiter).
  const stepId = `${paymentId}-${payment.status}`;

  if (opts.delayMs) {
    // A scheduled re-check (e.g. a payout still pending at Xendit). It gets its own id:
    // it is usually requested from inside the job that holds `stepId`.
    await settleQueue.add(
      "settle",
      { paymentId },
      { jobId: `${stepId}-at${Date.now() + opts.delayMs}`, delay: opts.delayMs },
    );
    return;
  }

  // jobId ties the job to (payment, status) so a duplicate of a queued or running step
  // is dropped. BullMQ also drops an id it has *finished*, which would silently swallow
  // every later nudge for a step that can be re-checked (PAYOUT_SUBMITTED waiting on
  // Xendit, a REFUND_PENDING retry) — so a finished job is cleared to make room.
  const existing = await settleQueue.getJob(stepId);
  if (existing) {
    const state = await existing.getState();
    if (state !== "completed" && state !== "failed") return; // already queued or running
    await existing.remove();
  }
  await settleQueue.add("settle", { paymentId }, { jobId: stepId });
}

const RELEASE_PAYMENT_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

const EXTEND_PAYMENT_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("pexpire", KEYS[1], ARGV[2])
else
  return 0
end
`;

const PENDING_MANUAL_REVIEW_TTL_SEC = 24 * 60 * 60;
const pendingHoldKey = (paymentId: string) => `heypay:manual-review-hold:${paymentId}`;

/**
 * Acquires a distributed Redis lock for a single payment so two worker replicas
 * cannot interleave rail polling, escrow release, or manual-review hold
 * persistence on the same payment. Renews the TTL periodically while held and
 * supports `assertHeld()` verification right before irreversible side effects.
 */
export async function acquirePaymentLock(
  paymentId: string,
  ttlMs = 120_000,
): Promise<PaymentLockHandle | null> {
  const key = `heypay:lock:payment:${paymentId}`;
  const token = crypto.randomUUID();
  const acquired = await withCommandTimeout(
    bullConnection.set(key, token, "PX", ttlMs, "NX"),
    REDIS_HOLD_CMD_TIMEOUT_MS,
    "acquirePaymentLock",
  );
  if (acquired !== "OK") return null;

  let released = false;
  let lost = false;
  let expiresAt = Date.now() + ttlMs;

  const renew = async (): Promise<boolean> => {
    if (released || lost) return false;
    const startedAt = Date.now();
    try {
      const ok = await withCommandTimeout(
        bullConnection.eval(EXTEND_PAYMENT_LOCK_LUA, 1, key, token, String(ttlMs)),
        REDIS_HOLD_CMD_TIMEOUT_MS,
        "renewPaymentLock",
      );
      if (ok === 1) {
        // Compute conservative lease expiry from BEFORE the Redis round-trip so
        // a delayed Redis response can never authorize work after the TTL elapsed.
        const nextExpiry = startedAt + ttlMs;
        if (Date.now() >= nextExpiry) {
          lost = true;
          return false;
        }
        expiresAt = nextExpiry;
        return true;
      }
      lost = true;
      return false;
    } catch {
      return false;
    }
  };

  const renewEveryMs = Math.max(5_000, Math.floor(ttlMs / 3));
  const timer = setInterval(() => {
    void renew();
  }, renewEveryMs);
  timer.unref?.();

  return {
    release: async () => {
      if (released) return;
      released = true;
      clearInterval(timer);
      try {
        await withCommandTimeout(
          bullConnection.eval(RELEASE_PAYMENT_LOCK_LUA, 1, key, token),
          REDIS_HOLD_CMD_TIMEOUT_MS,
          "releasePaymentLock",
        );
      } catch {
        // Lock expires via TTL if Redis disconnects mid-release.
      }
    },
    stopRenewalWithoutRelease: () => {
      released = true;
      clearInterval(timer);
    },
    assertHeld: async () => {
      if (released || lost) return false;
      if (Date.now() >= expiresAt) {
        lost = true;
        return false;
      }
      return renew();
    },
  };
}

/**
 * Persists a pending manual-review hold in Redis when Postgres is transiently
 * unavailable so any other worker replica receiving a job for this payment
 * immediately persists the hold instead of polling the rail or settling.
 */
export async function setPendingManualReviewHold(
  paymentId: string,
  payload: ManualReviewPersistPayload,
): Promise<void> {
  await withCommandTimeout(
    bullConnection.set(
      pendingHoldKey(paymentId),
      JSON.stringify(payload),
      "EX",
      PENDING_MANUAL_REVIEW_TTL_SEC,
    ),
    REDIS_HOLD_CMD_TIMEOUT_MS,
    "setPendingManualReviewHold",
  );
}

export async function getPendingManualReviewHold(
  paymentId: string,
): Promise<ManualReviewPersistPayload | null> {
  try {
    const raw = await withCommandTimeout(
      bullConnection.get(pendingHoldKey(paymentId)),
      REDIS_HOLD_CMD_TIMEOUT_MS,
      "getPendingManualReviewHold",
    );
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ManualReviewPersistPayload>;
      if (typeof parsed.reference === "string" && typeof parsed.reason === "string") {
        return {
          reference: parsed.reference,
          reason: parsed.reason,
          metadata: parsed.metadata,
          decidedAt: parsed.decidedAt,
        };
      }
    }
  } catch {
    // Fall through to queued job inspection below.
  }

  // Fallback: inspect ALL indexed deterministic persistManualReview slots in
  // BullMQ in parallel in case the dedicated Redis key write failed while job
  // enqueue succeeded (scanning every slot ensures a pruned earlier slot can
  // never hide a pending retry in a higher slot).
  try {
    return await withCommandTimeout(
      (async (): Promise<ManualReviewPersistPayload | null> => {
        const jobs = await Promise.all(
          Array.from({ length: MAX_MANUAL_REVIEW_SLOTS }, (_, i) =>
            settleQueue.getJob(manualReviewSlotId(paymentId, i)),
          ),
        );
        for (const job of jobs) {
          if (!job) continue;
          const state = await job.getState();
          if (state !== "waiting" && state !== "delayed" && state !== "active") continue;
          const payload = (job.data as SettleJobData | undefined)?.persistManualReview;
          if (
            payload &&
            typeof payload.reference === "string" &&
            typeof payload.reason === "string"
          ) {
            return payload;
          }
        }
        return null;
      })(),
      REDIS_HOLD_CMD_TIMEOUT_MS,
      "getPendingManualReviewHold(slots)",
    );
  } catch {
    // Ignore queue inspection error.
  }
  return null;
}

/** Drops a pending hold from both places it can be: its key and its queued retries. */
export async function clearPendingManualReviewHold(paymentId: string): Promise<void> {
  await withCommandTimeout(
    Promise.all([
      bullConnection.del(pendingHoldKey(paymentId)),
      ...Array.from({ length: MAX_MANUAL_REVIEW_SLOTS }, async (_, i) => {
        const job = await settleQueue.getJob(manualReviewSlotId(paymentId, i));
        // A retry that is running right now cannot be removed; it is done after this.
        await job?.remove().catch(() => {});
      }),
    ]),
    REDIS_HOLD_CMD_TIMEOUT_MS,
    "clearPendingManualReviewHold",
  );
}

/**
 * Queue the sponsored activation of a payer's new custodial wallet (see
 * jobs/wallet-activate.ts). Sign-up goes through requestWalletActivation in
 * @/server/wallet/activation, which decides whether there is anything to queue.
 */
export async function enqueueWalletActivation(userId: string): Promise<void> {
  // jobId drops a second request for the same payer.
  await walletActivateQueue.add("activate", { userId }, { jobId: userId });
}

/**
 * Queue the email that tells a shop it was paid (see jobs/merchant-paid-email.ts).
 * Bounded, because it is called while settling: Redis being down must not hold that up.
 */
export async function enqueueMerchantPaidEmail(paymentId: string): Promise<void> {
  const enqueue = async (): Promise<void> => {
    // jobId drops a second request for the same payment, also after the first is done.
    // A job that used up its tries is cleared, or it would block every later one.
    const existing = await merchantPaidEmailQueue.getJob(paymentId);
    if (existing && (await existing.isFailed())) await existing.remove();
    await merchantPaidEmailQueue.add("email", { paymentId }, { jobId: paymentId });
  };
  await withCommandTimeout(enqueue(), REDIS_HOLD_CMD_TIMEOUT_MS, "enqueueMerchantPaidEmail");
}

/**
 * Looks for events to send every 5 seconds. Safe to ask for again: it stays one
 * schedule. The worker does so every minute, because Redis can lose it.
 */
export async function scheduleWebhookSweep(): Promise<void> {
  await merchantWebhooksQueue.add(
    "sweep",
    {},
    { repeat: { every: 5_000 }, jobId: "webhook-sweep-cron" },
  );
}

/** Queue the next attempt to send an event (see jobs/deliver-webhook.ts). */
export async function enqueueWebhookDelivery(d: {
  id: string;
  attemptCount: number;
}): Promise<void> {
  // jobId drops a second request for the same attempt while one is waiting or running.
  await withCommandTimeout(
    merchantWebhooksQueue.add(
      "deliver",
      { deliveryId: d.id },
      { jobId: `${d.id}-${d.attemptCount + 1}` },
    ),
    REDIS_HOLD_CMD_TIMEOUT_MS,
    "enqueueWebhookDelivery",
  );
}
