import { asAdmin, asPayer, makeRequest, resetDb } from "./helpers";
import { describe, it, expect, beforeEach } from "vitest";
import { GET as DEEP } from "@/app/api/admin/health/route";
import { GET as SHALLOW } from "@/app/api/health/route";
import { LAST_BEAT_KEY, recordHeartbeat } from "@/server/queue/heartbeat";
import { bullConnection } from "@/server/queue/queues";

type HealthComponent = { name: string; status: string; queueDepth?: number };

describe("admin health", () => {
  beforeEach(async () => {
    await resetDb();
    await recordHeartbeat();
  });

  it("reports a status per component", async () => {
    await asAdmin();
    const res = await DEEP(makeRequest("GET", "/api/admin/health"), {
      params: Promise.resolve({}),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { components: HealthComponent[] };
    const names = body.components.map((c) => c.name).sort();
    expect(names).toEqual(["payouts", "queue", "rates", "redis", "stellar", "storage", "worker"]);
    for (const c of body.components) expect(["ok", "degraded", "down"]).toContain(c.status);
    const queue = body.components.find((c) => c.name === "queue");
    expect(typeof queue?.queueDepth).toBe("number");
  });

  it("reports the worker down, and with it the system, without a heartbeat", async () => {
    await bullConnection.del(LAST_BEAT_KEY);
    await asAdmin();
    const res = await DEEP(makeRequest("GET", "/api/admin/health"), {
      params: Promise.resolve({}),
    });
    expect(res.status).toBe(503);
    const body = (await res.json()) as { status: string; components: HealthComponent[] };
    expect(body.status).toBe("down");
    expect(body.components.find((c) => c.name === "worker")?.status).toBe("down");
  });

  it("requires ADMIN for the deep check", async () => {
    await asPayer();
    const res = await DEEP(makeRequest("GET", "/api/admin/health"), {
      params: Promise.resolve({}),
    });
    expect(res.status).toBe(403);
  });

  it("public shallow check needs no auth and returns ok", async () => {
    const res = await SHALLOW(makeRequest("GET", "/api/health"));
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe("ok");
  });
});
