import { and, eq, gte } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { authenticateAgent } from "@/lib/agent-auth";
import {
  HOST_METRICS_DEDUP_WINDOW,
  HOST_METRICS_MAX_BODY_BYTES,
  sanitizeHostMetricsSample,
} from "@/lib/host/ingest";

export const dynamic = "force-dynamic";

/**
 * 远程节点上报一份主机指标样本。
 *
 * **一次只收一条样本**，不做 `samples[]` 批量：服务端时间纪律要求每行 `ts = now`，
 * 一批缓存样本会全部塌到同一个时间戳上，正好毁掉这个功能要产出的时间序列。
 * 60 秒粒度下，投递失败就丢弃才是诚实的数据。
 *
 * 业务性拒收返回 **200 而不是 4xx**：agent 的 `safeRun` 把任何抛出都当成传输失败并做
 * 30s→300s 退避，而退避修不好时钟偏移，还会连带拖住同一循环里的探测和 GFW 定时器。
 *
 * 与另外两个 agent 上报接口一致，这里用 agent token 鉴权而不是 `isAuthorizedMutation`。
 * 任何情况下都不打印请求体。
 */
export async function POST(req: Request) {
  const node = await authenticateAgent(req);
  if (!node) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }

  // App Router 的 route handler 没有默认请求体大小限制，这个检查是承重的。
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > HOST_METRICS_MAX_BODY_BYTES) {
    return Response.json({ error: "payload too large" }, { status: 413 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  const raw = (body as { sample?: unknown } | null)?.sample;

  const now = Math.floor(Date.now() / 1000);
  const result = sanitizeHostMetricsSample(raw, node.id, now);
  if (!result.ok) {
    if (result.reason === "invalid_shape") {
      return Response.json({ error: "sample object required" }, { status: 400 });
    }
    return Response.json(
      { accepted: 0, rejected: 1, reason: result.reason, serverTime: now },
      { status: 200 },
    );
  }

  const [existing] = await db
    .select({ id: schema.hostMetrics.id })
    .from(schema.hostMetrics)
    .where(
      and(
        eq(schema.hostMetrics.nodeId, node.id),
        gte(schema.hostMetrics.ts, now - HOST_METRICS_DEDUP_WINDOW),
      ),
    )
    .limit(1);
  if (existing) {
    return Response.json(
      { accepted: 0, rejected: 1, reason: "duplicate", serverTime: now },
      { status: 200 },
    );
  }

  await db.insert(schema.hostMetrics).values(result.row);
  return Response.json({ accepted: 1, rejected: 0, serverTime: now });
}
