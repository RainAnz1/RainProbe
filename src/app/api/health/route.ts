import { assertDatabaseHealthy, getWorkerHealth } from "@/lib/health";

export const dynamic = "force-dynamic";

export async function GET() {
  const ts = Math.floor(Date.now() / 1000);
  try {
    assertDatabaseHealthy();
    return Response.json({ ok: true, ts, database: "healthy", worker: getWorkerHealth(ts) });
  } catch (err) {
    console.error("[health] database check failed:", err);
    return Response.json(
      { ok: false, ts, database: "unavailable", worker: null },
      { status: 503 },
    );
  }
}
