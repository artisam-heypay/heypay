import { NextResponse } from "next/server";
import { readWorkerHealth } from "@/server/queue/heartbeat";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Public, for an uptime checker. Kept apart from /api/health, so that a dead worker
// never blocks a deploy of the web app or restarts it.
export async function GET(): Promise<NextResponse> {
  const health = await readWorkerHealth();
  return NextResponse.json(health, {
    status: health.status === "ok" ? 200 : 503,
    headers: { "cache-control": "no-store" },
  });
}
