import { authEnabled, getAuthState } from "@/lib/admin-session";
import { dbReady } from "@/lib/db";
import { assertDatabaseHealthy } from "@/lib/health";
import { getRuntimeSnapshot } from "@/lib/runtime";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  await dbReady;
  const ts = Math.floor(Date.now() / 1000);
  try {
    await assertDatabaseHealthy();
    const runtime = await getRuntimeSnapshot(ts);
    const unhealthy = runtime.worker.status === "stale";
    const degraded = runtime.worker.failingJobs > 0 || runtime.jobs.some((job) => job.status === "overdue");
    return Response.json(
      {
        ok: !unhealthy,
        status: unhealthy ? "unhealthy" : degraded ? "degraded" : "healthy",
        ts,
        database: "healthy",
        ...(!authEnabled() || getAuthState(req).authenticated ? runtime : {}),
      },
      { status: unhealthy ? 503 : 200 },
    );
  } catch (err) {
    console.error("[health] database check failed:", err);
    return Response.json(
      { ok: false, ts, database: "unavailable", worker: null },
      { status: 503 },
    );
  }
}
