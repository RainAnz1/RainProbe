import { dbReady } from "@/lib/db";
import { assertDatabaseHealthy } from "@/lib/health";

export const dynamic = "force-dynamic";

/** Web 就绪要求数据库可读；worker 有独立健康检查，不参与 Web 启动依赖。 */
export async function GET() {
  await dbReady;
  const ts = Math.floor(Date.now() / 1000);
  try {
    await assertDatabaseHealthy();
    return Response.json({ ok: true, status: "ready", ts, database: "healthy" });
  } catch (error) {
    console.error("[readiness] database check failed:", error);
    return Response.json(
      { ok: false, status: "not_ready", ts, database: "unavailable" },
      { status: 503 },
    );
  }
}
