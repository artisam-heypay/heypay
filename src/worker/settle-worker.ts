// src/worker/settle-worker.ts
import "server-only";
import { Worker } from "bullmq";
import { HEARTBEAT_JOB, recordHeartbeat } from "@/server/queue/heartbeat";
import { processSettleJob } from "@/server/queue/jobs/settle";
import { QUEUE_NAMES, bullConnection, type SettleJobData } from "@/server/queue/queues";

export function startSettleWorker(): Worker {
  return new Worker(
    QUEUE_NAMES.settle,
    async (job) => {
      if (job.name === HEARTBEAT_JOB) await recordHeartbeat();
      else await processSettleJob({ data: job.data as SettleJobData });
    },
    { connection: bullConnection, concurrency: 5 },
  );
}
