export const dynamic = "force-dynamic";

/** 仅证明 Web 进程能响应，不访问数据库或 worker 状态。 */
export async function GET() {
  return Response.json({
    ok: true,
    status: "alive",
    ts: Math.floor(Date.now() / 1000),
    uptimeSeconds: Math.floor(process.uptime()),
  });
}
