// src/server/queue/heartbeat.ts
import "server-only";
import { bullConnection, settleQueue, withCommandTimeout } from "@/server/queue/queues";

export type WorkerHealth = {
  status: "ok" | "down";
  /** Null when no usable heartbeat could be read. */
  lastSeenSec: number | null;
};

export const HEARTBEAT_JOB = "heartbeat";
export const LAST_BEAT_KEY = "heypay:worker:last-heartbeat";
const MAX_AGE_MS = 3 * 60_000;
const READ_TIMEOUT_MS = 3_000;

/**
 * Asks the settle worker for a sign of life. It travels the same queue as payments,
 * so a worker that is stuck on those stops answering too. The fixed id keeps at most
 * one waiting.
 */
export async function sendHeartbeat(): Promise<void> {
  await settleQueue.add(
    HEARTBEAT_JOB,
    {},
    { jobId: HEARTBEAT_JOB, attempts: 1, removeOnComplete: true, removeOnFail: true },
  );
}

/** Called by the settle worker when it reaches a heartbeat job. */
export async function recordHeartbeat(): Promise<void> {
  await bullConnection.set(LAST_BEAT_KEY, Date.now());
}

export async function readWorkerHealth(): Promise<WorkerHealth> {
  const down: WorkerHealth = { status: "down", lastSeenSec: null };
  let raw: string | null;
  try {
    raw = await withCommandTimeout(
      bullConnection.get(LAST_BEAT_KEY),
      READ_TIMEOUT_MS,
      "readWorkerHealth",
    );
  } catch {
    return down;
  }
  const beatAt = Number(raw);
  const ageMs = Date.now() - beatAt;
  // The two services' clocks may differ a little. A time further ahead than that is not
  // a heartbeat, and would look fresh until the clock caught up with it.
  if (!Number.isSafeInteger(beatAt) || beatAt <= 0 || ageMs < -MAX_AGE_MS) return down;
  return {
    status: ageMs <= MAX_AGE_MS ? "ok" : "down",
    lastSeenSec: Math.max(0, Math.round(ageMs / 1000)),
  };
}
