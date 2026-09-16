import { and, eq, gte } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { authenticateAgent } from "@/lib/agent-auth";
import {
  classifyProbeError,
  PROBE_ERROR_KINDS,
  type ProbeErrorKind,
} from "@/lib/probes/probe-error";

export const dynamic = "force-dynamic";

const CLOCK_SKEW_LIMIT = 300;
const DEDUP_WINDOW = 60;

/** agent 上报的 errorKind 不可信，未知取值一律回退到服务端分类。 */
function normalizeErrorKind(kind: string | null, error: string | null): ProbeErrorKind {
  return (PROBE_ERROR_KINDS as readonly string[]).includes(kind ?? "")
    ? (kind as ProbeErrorKind)
    : classifyProbeError(error);
}

interface AgentProbeResult {
  targetId: number;
  method: string;
  ok: boolean;
  latencyMs: number | null;
  error: string | null;
  errorKind: string | null;
  agentTs: number;
}

export async function POST(req: Request) {
  const node = await authenticateAgent(req);
  if (!node) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  let body: { results?: AgentProbeResult[] };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  if (!Array.isArray(body.results) || body.results.length === 0) {
    return Response.json({ error: "results array required" }, { status: 400 });
  }
  if (body.results.length > 500) {
    return Response.json({ error: "too many results (max 500)" }, { status: 400 });
  }

  const now = Math.floor(Date.now() / 1000);
  const targetIds = new Set(
    (await db.select({ id: schema.targets.id }).from(schema.targets)).map((t: { id: number }) => t.id),
  );

  let accepted = 0;
  let rejected = 0;

  for (const r of body.results) {
    if (!targetIds.has(r.targetId)) {
      rejected++;
      continue;
    }
    if (typeof r.agentTs === "number" && Math.abs(r.agentTs - now) > CLOCK_SKEW_LIMIT) {
      rejected++;
      continue;
    }
    const [existing] = await db
      .select({ id: schema.probeResults.id })
      .from(schema.probeResults)
      .where(
        and(
          eq(schema.probeResults.targetId, r.targetId),
          eq(schema.probeResults.nodeId, node.id),
          gte(schema.probeResults.ts, now - DEDUP_WINDOW),
        ),
      )
      .limit(1);
    if (existing) {
      rejected++;
      continue;
    }
    await db.insert(schema.probeResults)
      .values({
        targetId: r.targetId,
        ts: now,
        method: r.method || "tcp",
        ok: r.ok,
        latencyMs: r.latencyMs,
        error: r.error ?? null,
        errorKind: r.ok ? null : normalizeErrorKind(r.errorKind, r.error),
        nodeId: node.id,
      });
    accepted++;
  }

  return Response.json({ accepted, rejected, serverTime: now });
}
