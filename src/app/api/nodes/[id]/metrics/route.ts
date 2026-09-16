import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import {
  getHostMetricSeries,
  getLatestHostMetrics,
  HOST_METRICS_FRESH_SECONDS,
} from "@/lib/queries";
import { bucketHostMetricSeries, bucketSecondsFor, parseRange, RANGE_SECONDS } from "@/lib/stats";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * 某个节点的主机资源指标：最新一行 + 分桶时间序列。
 *
 * 放在 `/api/nodes/` 而不是 `/api/agent/nodes/`——它是面板读接口，没有 agent token 语义，
 * 与 `GET /api/targets/:id/probes` 对称，鉴权口径也和后者一致。
 * 这些数据任何情况下都不得进入 `/status` 或 `/api/status`。
 */
export async function GET(req: Request, { params }: Ctx) {
  const { id: nodeId } = await params;
  const [node] = await db
    .select({ id: schema.probeNodes.id, name: schema.probeNodes.name })
    .from(schema.probeNodes)
    .where(eq(schema.probeNodes.id, nodeId))
    .limit(1);
  if (!node) {
    return Response.json({ error: "节点不存在" }, { status: 404 });
  }

  const url = new URL(req.url);
  const range = parseRange(url.searchParams.get("range"));
  const since = Math.floor(Date.now() / 1000) - RANGE_SECONDS[range];
  const bucketSec = bucketSecondsFor(range);

  return Response.json({
    nodeId: node.id,
    nodeName: node.name,
    range,
    bucketSeconds: bucketSec,
    freshSeconds: HOST_METRICS_FRESH_SECONDS,
    latest: await getLatestHostMetrics(node.id),
    series: bucketHostMetricSeries(await getHostMetricSeries(node.id, since), bucketSec),
  });
}
