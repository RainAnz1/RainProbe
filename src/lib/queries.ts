import { and, desc, eq, gte, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Target } from "@/lib/db";

export type TargetStatus = "pending" | "up" | "degraded" | "down";

export interface TargetWithStatus {
  target: Target;
  status: TargetStatus;
  lastLatencyMs: number | null;
  lastProbeTs: number | null;
  uptime24h: number | null;
  sslDaysLeft: number | null;
  sslNotAfter: number | null;
  sslStatus: string | null;
  gfwVerdict: string | null;
  hasOpenIncident: boolean;
}

/** 连续失败次数达到该值判定为 down 并触发告警 */
export const DOWN_THRESHOLD = 3;

export function statusFromRecentProbes(
  recent: { ok: boolean }[],
  recoveryThreshold = 1,
  hasOpenDownIncident = false,
): TargetStatus {
  if (recent.length === 0) return "pending";
  if (hasOpenDownIncident) {
    const successCount = recent.findIndex((probe) => !probe.ok);
    const leadingSuccesses = successCount === -1 ? recent.length : successCount;
    if (leadingSuccesses >= recoveryThreshold) return "up";
    return recent[0].ok ? "degraded" : "down";
  }
  if (recent[0].ok) return "up";
  if (recent.length >= DOWN_THRESHOLD && recent.every((r) => !r.ok)) return "down";
  return "degraded";
}

export function getTargetById(id: number): Target | undefined {
  return db.select().from(schema.targets).where(eq(schema.targets.id, id)).get();
}

export function getTargetsWithStatus(): TargetWithStatus[] {
  const rows = db
    .select()
    .from(schema.targets)
    .orderBy(schema.targets.groupName, schema.targets.name)
    .all();
  const now = Math.floor(Date.now() / 1000);
  const dayAgo = now - 86_400;

  return rows.map((t) => {
    const recent = db
      .select()
      .from(schema.probeResults)
      .where(eq(schema.probeResults.targetId, t.id))
      .orderBy(desc(schema.probeResults.ts))
      .limit(Math.max(DOWN_THRESHOLD, t.recoveryThreshold))
      .all();
    const dayProbes = db
      .select({ ok: schema.probeResults.ok })
      .from(schema.probeResults)
      .where(and(eq(schema.probeResults.targetId, t.id), gte(schema.probeResults.ts, dayAgo)))
      .all();
    const lastSsl = db
      .select()
      .from(schema.sslChecks)
      .where(eq(schema.sslChecks.targetId, t.id))
      .orderBy(desc(schema.sslChecks.ts))
      .limit(1)
      .get();
    const lastGfw = db
      .select()
      .from(schema.gfwChecks)
      .where(eq(schema.gfwChecks.targetId, t.id))
      .orderBy(desc(schema.gfwChecks.ts))
      .limit(1)
      .get();
    const openIncidents = db
      .select()
      .from(schema.incidents)
      .where(and(eq(schema.incidents.targetId, t.id), isNull(schema.incidents.resolvedAt)))
      .all();

    const hasOpenDownIncident = openIncidents.some((incident) => incident.kind === "down");
    const status = statusFromRecentProbes(
      recent,
      t.recoveryThreshold,
      hasOpenDownIncident,
    );
    const okCount = dayProbes.reduce((s, p) => s + (p.ok ? 1 : 0), 0);
    const last = recent[0];

    return {
      target: t,
      status,
      lastLatencyMs: last?.ok === true ? (last.latencyMs ?? null) : null,
      lastProbeTs: last?.ts ?? null,
      uptime24h: dayProbes.length ? Math.round((okCount / dayProbes.length) * 1000) / 10 : null,
      sslDaysLeft: lastSsl?.daysLeft ?? null,
      sslNotAfter: lastSsl?.notAfter ?? null,
      sslStatus: lastSsl?.status ?? null,
      gfwVerdict: lastGfw?.verdict ?? null,
      hasOpenIncident: openIncidents.length > 0,
    };
  });
}

export function summarize(rows: TargetWithStatus[]) {
  return {
    total: rows.length,
    up: rows.filter((r) => r.status === "up").length,
    down: rows.filter((r) => r.status === "down").length,
    degraded: rows.filter((r) => r.status === "degraded").length,
    pending: rows.filter((r) => r.status === "pending").length,
    sslExpiring: rows.filter((r) => r.sslDaysLeft !== null && r.sslDaysLeft <= 30).length,
    gfwSuspected: rows.filter(
      (r) => r.gfwVerdict === "suspected_blocked" || r.gfwVerdict === "confirmed_blocked",
    ).length,
  };
}

/** 节点视为在线的最长静默时间；与 /api/agent/nodes 保持一致 */
export const NODE_ONLINE_SECONDS = 300;
/** 参与事件裁决的节点活跃窗口；与 jobs/probe.ts、jobs/gfw.ts 保持一致 */
export const NODE_ACTIVE_SECONDS = 600;

export interface ProbeNodeSummary {
  id: string;
  name: string;
  region: string;
  isp: string;
  isBuiltin: boolean;
  enabled: boolean;
  lastSeenAt: number | null;
  isOnline: boolean;
}

export function getProbeNodes(): ProbeNodeSummary[] {
  const now = Math.floor(Date.now() / 1000);
  return db
    .select()
    .from(schema.probeNodes)
    .orderBy(desc(schema.probeNodes.isBuiltin), schema.probeNodes.name)
    .all()
    .map((n) => ({
      id: n.id,
      name: n.name,
      region: n.region,
      isp: n.isp,
      isBuiltin: n.isBuiltin,
      enabled: n.enabled,
      lastSeenAt: n.lastSeenAt,
      isOnline: n.enabled && n.lastSeenAt != null && n.lastSeenAt > now - NODE_ONLINE_SECONDS,
    }));
}

export function getActiveNodes(): ProbeNodeSummary[] {
  const now = Math.floor(Date.now() / 1000);
  return getProbeNodes().filter(
    (n) => n.enabled && n.lastSeenAt != null && n.lastSeenAt > now - NODE_ACTIVE_SECONDS,
  );
}

export interface NodeProbeComparison {
  node: ProbeNodeSummary;
  sampleCount: number;
  okCount: number;
  successRate: number | null;
  avgLatencyMs: number | null;
  lastOk: boolean | null;
  lastTs: number | null;
  lastError: string | null;
  gfwVerdict: string | null;
}

/** 每个活跃节点最近 N 次探测的成功率与平均延迟，用于目标详情页的节点对比卡片。 */
export function getNodeProbeComparison(targetId: number, limit = 10): NodeProbeComparison[] {
  const rows: NodeProbeComparison[] = [];
  for (const node of getActiveNodes()) {
    const recent = db
      .select({
        ok: schema.probeResults.ok,
        latencyMs: schema.probeResults.latencyMs,
        ts: schema.probeResults.ts,
        error: schema.probeResults.error,
      })
      .from(schema.probeResults)
      .where(
        and(
          eq(schema.probeResults.targetId, targetId),
          eq(schema.probeResults.nodeId, node.id),
        ),
      )
      .orderBy(desc(schema.probeResults.ts))
      .limit(limit)
      .all();
    if (recent.length === 0) continue;

    const okCount = recent.filter((r) => r.ok).length;
    const latencies = recent
      .filter((r) => r.ok && r.latencyMs != null)
      .map((r) => r.latencyMs as number);
    const lastGfw = db
      .select({ verdict: schema.gfwChecks.verdict })
      .from(schema.gfwChecks)
      .where(
        and(eq(schema.gfwChecks.targetId, targetId), eq(schema.gfwChecks.nodeId, node.id)),
      )
      .orderBy(desc(schema.gfwChecks.ts))
      .limit(1)
      .get();

    rows.push({
      node,
      sampleCount: recent.length,
      okCount,
      successRate: Math.round((okCount / recent.length) * 1000) / 10,
      avgLatencyMs: latencies.length
        ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
        : null,
      lastOk: recent[0].ok,
      lastTs: recent[0].ts,
      lastError: recent[0].error,
      gfwVerdict: lastGfw?.verdict ?? null,
    });
  }
  return rows;
}
