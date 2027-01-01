// Whether the outside world can tell that the payment worker has stopped: from the
// heartbeat job, through the real queue in Redis, to the public endpoint.
import { createServer, type AddressInfo, type Socket } from "node:net";
import { Worker } from "bullmq";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { processSettleJob } = vi.hoisted(() => ({ processSettleJob: vi.fn() }));
vi.mock("@/server/queue/jobs/settle", () => ({ processSettleJob }));

import { GET as appHealth } from "@/app/api/health/route";
import { GET } from "@/app/api/health/worker/route";
import { LAST_BEAT_KEY, recordHeartbeat, sendHeartbeat } from "@/server/queue/heartbeat";
import { bullConnection, QUEUE_NAMES, settleQueue } from "@/server/queue/queues";
import { startSettleWorker } from "@/worker/settle-worker";

let worker: Worker | undefined;

beforeEach(async () => {
  await settleQueue.obliterate({ force: true });
  await bullConnection.del(LAST_BEAT_KEY);
  processSettleJob.mockReset().mockResolvedValue(undefined);
});
afterEach(async () => {
  await worker?.close();
  worker = undefined;
  await settleQueue.resume();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function beatAt(msAgo: number) {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() - msAgo });
  await recordHeartbeat();
  vi.useRealTimers();
}
const status = async () => (await GET()).status;
const turnsGreen = () => vi.waitFor(async () => expect(await status()).toBe(200), 5_000);
/** Long enough for a free worker to answer: it takes a few milliseconds. */
const giveItTime = () => new Promise((resolve) => setTimeout(resolve, 500));

describe("GET /api/health/worker", () => {
  it("is 200 while the last heartbeat is recent, and says only how old it is", async () => {
    await beatAt(170_000);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", lastSeenSec: 170 });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("is 503 once the last heartbeat is more than 3 minutes old", async () => {
    await beatAt(190_000);
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "down", lastSeenSec: 190 });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("is 503 when there never was a heartbeat, while /api/health stays 200", async () => {
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "down", lastSeenSec: null });
    expect((await appHealth()).status).toBe(200);
  });

  it.each(["", "soon", "-1", "1e400", String(Date.now() + 86_400_000)])(
    "is 503 when the stored time is unusable (%j)",
    async (value) => {
      await bullConnection.set(LAST_BEAT_KEY, value);
      const res = await GET();
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ status: "down", lastSeenSec: null });
    },
  );

  it("allows for a worker whose clock runs a little ahead", async () => {
    await beatAt(-5_000);
    expect(await (await GET()).json()).toEqual({ status: "ok", lastSeenSec: 0 });
  });

  it("answers 503 instead of hanging when Redis never answers", async () => {
    const sockets: Socket[] = [];
    const silent = createServer((socket) => void sockets.push(socket.resume()));
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    vi.stubEnv("REDIS_URL", `redis://127.0.0.1:${(silent.address() as AddressInfo).port}`);
    vi.resetModules();
    const route = await import("@/app/api/health/worker/route");
    const { bullConnection: silentConnection } = await import("@/server/queue/queues");
    try {
      const res = await route.GET();
      expect(sockets.length).toBeGreaterThan(0);
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ status: "down", lastSeenSec: null });
    } finally {
      silentConnection.disconnect();
      sockets.forEach((socket) => socket.destroy());
      silent.close();
    }
  }, 6_000);
});

describe("the heartbeat", () => {
  it("goes through the settle worker, touches no payment and leaves nothing queued", async () => {
    worker = startSettleWorker();
    await sendHeartbeat();
    await turnsGreen();
    expect(processSettleJob).not.toHaveBeenCalled();
    await vi.waitFor(async () => {
      const counts = Object.values(await settleQueue.getJobCounts());
      expect(counts.every((n) => n === 0)).toBe(true);
    });

    await bullConnection.del(LAST_BEAT_KEY);
    await sendHeartbeat();
    await turnsGreen();
  });

  it("leaves payments to the settle job", async () => {
    worker = startSettleWorker();
    await settleQueue.add("settle", { paymentId: "p1" });
    await vi.waitFor(() =>
      expect(processSettleJob).toHaveBeenCalledWith({ data: { paymentId: "p1" } }),
    );
    expect(await status()).toBe(503);
  });

  it("does not arrive while the settle queue is paused, and waits only once", async () => {
    worker = startSettleWorker();
    await settleQueue.pause();
    await sendHeartbeat();
    await sendHeartbeat();
    await giveItTime();
    expect(await status()).toBe(503);
    expect(await settleQueue.count()).toBe(1);

    await settleQueue.resume();
    await turnsGreen();
  });

  it("does not arrive while every settle job is stuck", async () => {
    let unstick!: () => void;
    const stuck = new Promise<void>((resolve) => (unstick = resolve));
    processSettleJob.mockReturnValue(stuck);
    worker = startSettleWorker();
    try {
      for (let i = 0; i < 5; i++) await settleQueue.add("settle", { paymentId: `p${i}` });
      await vi.waitFor(() => expect(processSettleJob).toHaveBeenCalledTimes(5));
      await sendHeartbeat();
      await giveItTime();
      expect(await status()).toBe(503);
    } finally {
      unstick();
    }
    await turnsGreen();
  });

  it("gets through again after a version that does not know it has failed it", async () => {
    const older = new Worker(
      QUEUE_NAMES.settle,
      async () => {
        throw new Error("no such payment");
      },
      { connection: bullConnection },
    );
    const failed = new Promise((resolve) => older.once("failed", resolve));
    await sendHeartbeat();
    await failed;
    await older.close();
    expect(await status()).toBe(503);

    worker = startSettleWorker();
    await sendHeartbeat();
    await turnsGreen();
  });
});
