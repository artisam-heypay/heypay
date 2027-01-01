// src/worker/index.ts
import "dotenv/config"; // standalone Node process — load .env before anything reads env
import "server-only";
import { Worker } from "bullmq";
import {
  QUEUE_NAMES,
  bullConnection,
  depositPollQueue,
  reconcileQueue,
  scheduleWebhookSweep,
  type DeliverWebhookJobData,
  type MerchantPaidEmailJobData,
} from "@/server/queue/queues";
import { sendHeartbeat } from "@/server/queue/heartbeat";
import { processDepositPollJob } from "@/server/queue/jobs/deposit-poller";
import { processReconcileJob } from "@/server/queue/jobs/reconcile";
import { processWalletActivateJob } from "@/server/queue/jobs/wallet-activate";
import { processMerchantPaidEmailJob } from "@/server/queue/jobs/merchant-paid-email";
import {
  processDeliverWebhookJob,
  processWebhookSweepJob,
  WEBHOOK_CONCURRENCY,
} from "@/server/queue/jobs/deliver-webhook";
import { enabledAssets } from "@/lib/assets";
import { recordAssetRates } from "@/server/payments/rate";
import { isAssetConfigured } from "@/server/stellar/assets";
import { ensureBucket } from "@/server/storage/s3";
import { captureException } from "@/server/observability/error-tracking";
import { flushLogs, startLogShipping } from "@/server/observability/logs";
import { startSettleWorker } from "./settle-worker";

startLogShipping("heypay-worker");

async function main() {
  // Bucket bootstrap (MinIO dev / S3 prod). Non-fatal: settlement/deposit/reconcile jobs
  // don't touch object storage, so a transient S3 outage at boot must not kill the worker.
  try {
    await ensureBucket();
  } catch (err) {
    console.error("[worker] ensureBucket failed (continuing; uploads may be degraded)", err);
  }

  const settleWorker = startSettleWorker();
  const depositWorker = new Worker(
    QUEUE_NAMES.depositPoll,
    async () => {
      await processDepositPollJob();
    },
    { connection: bullConnection, concurrency: 1 },
  );
  const reconcileWorker = new Worker(
    QUEUE_NAMES.reconcile,
    async () => {
      // The rates the wallets compare with a day later. Never in the way of reconciling.
      await recordAssetRates(enabledAssets().filter(isAssetConfigured)).catch((err) =>
        captureException(err, { source: "worker", queue: QUEUE_NAMES.reconcile }),
      );
      await processReconcileJob();
    },
    { connection: bullConnection, concurrency: 1 },
  );
  const walletActivateWorker = new Worker(
    QUEUE_NAMES.walletActivate,
    async (job) => {
      await processWalletActivateJob({ data: job.data as { userId: string } });
    },
    // One at a time: every activation is sent from the one sponsor account, and
    // two built together would claim the same sequence number.
    { connection: bullConnection, concurrency: 1 },
  );

  const merchantPaidEmailWorker = new Worker(
    QUEUE_NAMES.merchantPaidEmail,
    async (job) => {
      await processMerchantPaidEmailJob({ data: job.data as MerchantPaidEmailJobData });
    },
    { connection: bullConnection, concurrency: 5 },
  );
  const merchantWebhooksWorker = new Worker(
    QUEUE_NAMES.merchantWebhooks,
    async (job) => {
      if (job.name === "sweep") await processWebhookSweepJob();
      else await processDeliverWebhookJob({ data: job.data as DeliverWebhookJobData });
    },
    { connection: bullConnection, concurrency: WEBHOOK_CONCURRENCY },
  );

  for (const w of [
    settleWorker,
    depositWorker,
    reconcileWorker,
    walletActivateWorker,
    merchantPaidEmailWorker,
    merchantWebhooksWorker,
  ]) {
    w.on("failed", (job, err) => {
      console.error(`[worker] ${w.name} job ${job?.id} failed`, err.message);
      captureException(err, {
        source: "worker",
        queue: w.name,
        jobId: job?.id,
        paymentId: (job?.data as { paymentId?: string } | undefined)?.paymentId,
      });
    });
  }

  // Repeatable jobs (idempotent processors). jobId keeps a single repeatable schedule.
  await depositPollQueue.add("poll", {}, { repeat: { every: 30_000 }, jobId: "deposit-poll-cron" });
  await reconcileQueue.add(
    "reconcile",
    {},
    { repeat: { every: 5 * 60_000 }, jobId: "reconcile-cron" },
  );
  await scheduleWebhookSweep();
  const keepSweeping = setInterval(() => {
    void scheduleWebhookSweep().catch((err) =>
      captureException(err, { source: "worker", queue: QUEUE_NAMES.merchantWebhooks }),
    );
  }, 60_000);

  const beat = () =>
    void sendHeartbeat().catch((err) =>
      captureException(err, { source: "worker", queue: QUEUE_NAMES.settle }),
    );
  // Not at the start too: a worker that keeps crashing as it starts would look alive.
  const keepBeating = setInterval(beat, 60_000);

  console.log(
    "[worker] started: settle, deposit-poll, reconcile, wallet-activate, merchant-paid-email, merchant-webhooks",
  );

  const shutdown = async (signal: string) => {
    console.log(`[worker] ${signal} received, shutting down`);
    clearInterval(keepSweeping);
    clearInterval(keepBeating);
    await Promise.allSettled([
      settleWorker.close(),
      depositWorker.close(),
      reconcileWorker.close(),
      walletActivateWorker.close(),
      merchantPaidEmailWorker.close(),
      merchantWebhooksWorker.close(),
    ]);
    await bullConnection.quit();
    await flushLogs();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("[worker] fatal", err);
  void flushLogs().finally(() => process.exit(1));
});
