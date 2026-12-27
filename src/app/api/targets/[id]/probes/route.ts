import { authEnabled, getAuthState } from "@/lib/admin-session";
import { and, asc, eq, gte, lte, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getTargetById, LOCAL_PROBE_NODE_ID } from "@/lib/queries";
import { probeQuality } from "@/lib/probe-quality";
import {
  bucketProbeSeries,
  bucketSecondsFor,
  parseRange,
  RANGE_SECONDS,
  uptimeFromCounts,
} from "@/lib/stats";
import { parsePositiveId } from "@/lib/validate";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  if (authEnabled() && !getAuthState(req).authenticated) return Response.json({ error: "请先登录" }, { status: 401 });
  const id = parsePositiveId((await params).id);
  if (id === null) {
    return Response.json({ error: "invalid id" }, { status: 400 });
  }
  const target = await getTargetById(id);
  if (!target) {
    return Response.json({ error: "目标不存在" }, { status: 404 });
  }

  const url = new URL(req.url);
  const range = parseRange(url.searchParams.get("range"));
  const scope = url.searchParams.get("scope") ?? "all";
  if (scope !== "all" && scope !== "current") {
    return Response.json({ error: "scope 只能是 all 或 current" }, { status: 400 });
  }
  const now = Math.floor(Date.now() / 1000);
  const since = now - RANGE_SECONDS[range];

  const p = schema.probeResults;
  const points = await db
    .select({
      ts: p.ts, ok: p.ok, latencyMs: p.latencyMs, retryCount: p.retryCount,
      errorKind: p.errorKind, revision: p.revision,
      // 仅为旧失败样本补分类、为 HTTP 异常提取状态码。原文不进入响应。
      error: sql<string | null>`case when not ${p.ok} and (${p.errorKind} is null or ${p.errorKind} = 'http_status')
        then ${p.error} end`,
    })
    .from(p)
    .where(and(
      eq(p.targetId, id), eq(p.nodeId, LOCAL_PROBE_NODE_ID),
      // 读取目标后若另一个窗口已更换探测对象，不能把新样本拼到旧版详情中。
      scope === "current" ? eq(p.revision, target.probeRevision) : lte(p.revision, target.probeRevision),
      gte(p.ts, since), lte(p.ts, now),
    ))
    .orderBy(asc(p.ts));

  const bucketSec = bucketSecondsFor(range);
  const quality = probeQuality(points, range, now, target.probeRevision);

  return Response.json({
    range, scope, quality, probeRevision: target.probeRevision,
    bucketSeconds: bucketSec,
    uptime: uptimeFromCounts(quality.total - quality.failed, quality.total),
    series: bucketProbeSeries(points, bucketSec),
  });
}
