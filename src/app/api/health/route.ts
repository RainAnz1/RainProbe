import { authEnabled, getAuthState } from "@/lib/admin-session";
import { assertDatabaseHealthy, getMonitoringHealth } from "@/lib/health";
import { getRuntimeSnapshot } from "@/lib/runtime";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const ts = Math.floor(Date.now() / 1000);
  try {
    await assertDatabaseHealthy();
    const runtime = await getRuntimeSnapshot(ts);
    const status = getMonitoringHealth(runtime.worker, runtime.jobs);
    const unhealthy = status === "unhealthy";
    return Response.json(
      {
        ok: !unhealthy,
        status,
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
