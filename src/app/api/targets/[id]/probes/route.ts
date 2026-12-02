import { authEnabled, getAuthState } from "@/lib/admin-session";
import { and, asc, eq, gte } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getTargetById, LOCAL_PROBE_NODE_ID } from "@/lib/queries";
import {
  bucketProbeSeries,
  bucketSecondsFor,
  parseRange,
  RANGE_SECONDS,
  uptimePct,
  type ProbePoint,
} from "@/lib/stats";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  if (authEnabled() && !getAuthState(req).authenticated) return Response.json({ error: "请先登录" }, { status: 401 });
  const { id: idRaw } = await params;
  const id = Number(idRaw);
  if (!Number.isInteger(id)) {
    return Response.json({ error: "invalid id" }, { status: 400 });
  }
  const target = await getTargetById(id);
  if (!target) {
    return Response.json({ error: "目标不存在" }, { status: 404 });
  }

  const url = new URL(req.url);
  const range = parseRange(url.searchParams.get("range"));
  const since = Math.floor(Date.now() / 1000) - RANGE_SECONDS[range];

  const rows = await db
    .select({ ts: schema.probeResults.ts, ok: schema.probeResults.ok, latencyMs: schema.probeResults.latencyMs })
    .from(schema.probeResults)
    .where(and(eq(schema.probeResults.targetId, id), eq(schema.probeResults.nodeId, LOCAL_PROBE_NODE_ID), gte(schema.probeResults.ts, since)))
    .orderBy(asc(schema.probeResults.ts));

  const points: ProbePoint[] = rows.map((r) => ({
    ts: r.ts,
    ok: r.ok,
    latencyMs: r.latencyMs ?? null,
  }));
  const bucketSec = bucketSecondsFor(range);

  return Response.json({
    range,
    bucketSeconds: bucketSec,
    uptime: uptimePct(points),
    series: bucketProbeSeries(points, bucketSec),
  });
}
