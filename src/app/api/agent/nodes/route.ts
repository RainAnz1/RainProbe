import { db, schema } from "@/lib/db";
import { getLatestHostMetricsByNode } from "@/lib/queries";

export const dynamic = "force-dynamic";

const NODE_ONLINE_SECONDS = 300;

export async function GET() {
  const now = Math.floor(Date.now() / 1000);
  type ProbeNode = typeof schema.probeNodes.$inferSelect;
  const nodes: ProbeNode[] = await db.select().from(schema.probeNodes);
  const metricsByNode = await getLatestHostMetricsByNode();
  return Response.json({
    nodes: nodes.map((n) => {
      const m = metricsByNode.get(n.id);
      return {
        id: n.id,
        name: n.name,
        region: n.region,
        isp: n.isp,
        isBuiltin: n.isBuiltin,
        enabled: n.enabled,
        lastSeenAt: n.lastSeenAt,
        registeredAt: n.registeredAt,
        ipAddress: n.ipAddress,
        version: n.version,
        isOnline: n.enabled && n.lastSeenAt != null && n.lastSeenAt > now - NODE_ONLINE_SECONDS,
        // 列表载荷刻意只给这几个标量：挂载点和进程名比节点名更具辨识度，
        // disks / netInterfaces / topProcesses 只在 /api/nodes/[id]/metrics 里出现。
        metrics: m
          ? {
              ts: m.ts,
              isFresh: m.isFresh,
              cpuPct: m.cpuPct,
              memUsedPct: m.memUsedPct,
              diskMaxUsedPct: m.diskMaxUsedPct,
              load1: m.load1,
            }
          : null,
      };
    }),
  });
}
