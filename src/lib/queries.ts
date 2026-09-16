import { and, asc, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Target } from "@/lib/db";
import type { HostMetricPoint } from "@/lib/stats";

export type TargetStatus = "pending" | "up" | "degraded" | "down";

export interface TargetTag {
  id: number;
  name: string;
}

export interface TargetWithStatus {
  target: Target;
  status: TargetStatus;
  tags: TargetTag[];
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

export async function getTargetById(id: number): Promise<Target | undefined> {
  const [row] = await db.select().from(schema.targets).where(eq(schema.targets.id, id)).limit(1);
  return row;
}

export async function getTargetsWithStatus(): Promise<TargetWithStatus[]> {
  const rows = await db
    .select()
    .from(schema.targets)
    .orderBy(schema.targets.groupName, schema.targets.name);
  const now = Math.floor(Date.now() / 1000);
  const dayAgo = now - 86_400;

  const allJunctions = await db
    .select({
      targetId: schema.targetTags.targetId,
      tagId: schema.tags.id,
      tagName: schema.tags.name,
    })
    .from(schema.targetTags)
    .innerJoin(schema.tags, eq(schema.tags.id, schema.targetTags.tagId))
    .orderBy(asc(schema.tags.name));
  const tagsByTarget = new Map<number, TargetTag[]>();
  for (const j of allJunctions) {
    const arr = tagsByTarget.get(j.targetId) ?? [];
    arr.push({ id: j.tagId, name: j.tagName });
    tagsByTarget.set(j.targetId, arr);
  }

  const results: TargetWithStatus[] = [];
  for (const t of rows) {
    const recent = await db
      .select()
      .from(schema.probeResults)
      .where(eq(schema.probeResults.targetId, t.id))
      .orderBy(desc(schema.probeResults.ts))
      .limit(Math.max(DOWN_THRESHOLD, t.recoveryThreshold));
    const dayProbes = await db
      .select({ ok: schema.probeResults.ok })
      .from(schema.probeResults)
      .where(and(eq(schema.probeResults.targetId, t.id), gte(schema.probeResults.ts, dayAgo)));
    const [lastSsl] = await db
      .select()
      .from(schema.sslChecks)
      .where(eq(schema.sslChecks.targetId, t.id))
      .orderBy(desc(schema.sslChecks.ts))
      .limit(1);
    const [lastGfw] = await db
      .select()
      .from(schema.gfwChecks)
      .where(eq(schema.gfwChecks.targetId, t.id))
      .orderBy(desc(schema.gfwChecks.ts))
      .limit(1);
    const openIncidents = await db
      .select()
      .from(schema.incidents)
      .where(and(eq(schema.incidents.targetId, t.id), isNull(schema.incidents.resolvedAt)));

    const hasOpenDownIncident = openIncidents.some((incident) => incident.kind === "down");
    const status = statusFromRecentProbes(
      recent,
      t.recoveryThreshold,
      hasOpenDownIncident,
    );
    const okCount = dayProbes.reduce((s, p) => s + (p.ok ? 1 : 0), 0);
    const last = recent[0];

    results.push({
      target: t,
      status,
      tags: tagsByTarget.get(t.id) ?? [],
      lastLatencyMs: last?.ok === true ? (last.latencyMs ?? null) : null,
      lastProbeTs: last?.ts ?? null,
      uptime24h: dayProbes.length ? Math.round((okCount / dayProbes.length) * 1000) / 10 : null,
      sslDaysLeft: lastSsl?.daysLeft ?? null,
      sslNotAfter: lastSsl?.notAfter ?? null,
      sslStatus: lastSsl?.status ?? null,
      gfwVerdict: lastGfw?.verdict ?? null,
      hasOpenIncident: openIncidents.length > 0,
    });
  }
  return results;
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

export async function getProbeNodes(): Promise<ProbeNodeSummary[]> {
  const now = Math.floor(Date.now() / 1000);
  const rows = await db
    .select()
    .from(schema.probeNodes)
    .orderBy(desc(schema.probeNodes.isBuiltin), schema.probeNodes.name);
  return rows.map((n) => ({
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

export async function getActiveNodes(): Promise<ProbeNodeSummary[]> {
  const now = Math.floor(Date.now() / 1000);
  return (await getProbeNodes()).filter(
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
export async function getNodeProbeComparison(targetId: number, limit = 10): Promise<NodeProbeComparison[]> {
  const rows: NodeProbeComparison[] = [];
  for (const node of await getActiveNodes()) {
    const recent = await db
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
      .limit(limit);
    if (recent.length === 0) continue;

    const okCount = recent.filter((r) => r.ok).length;
    const latencies = recent
      .filter((r) => r.ok && r.latencyMs != null)
      .map((r) => r.latencyMs as number);
    const [lastGfw] = await db
      .select({ verdict: schema.gfwChecks.verdict })
      .from(schema.gfwChecks)
      .where(
        and(eq(schema.gfwChecks.targetId, targetId), eq(schema.gfwChecks.nodeId, node.id)),
      )
      .orderBy(desc(schema.gfwChecks.ts))
      .limit(1);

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

// ---------------------------------------------------------------------------
// 主机资源指标
// ---------------------------------------------------------------------------

/**
 * 最新一行主机指标仍算「新鲜」的最长时间。
 * 采样间隔 60 秒，180 秒给了三次失败的余量，比节点在线窗口更严——
 * 节点的 last_seen_at 会被任何 Agent 请求刷新，不能代表指标还在更新。
 */
export const HOST_METRICS_FRESH_SECONDS = 180;

export interface HostMetricsDisk {
  mount: string;
  fsType: string;
  totalBytes: number | null;
  freeBytes: number | null;
  usedPct: number | null;
}

export interface HostMetricsIface {
  iface: string;
  rxBytesPerSec: number | null;
  txBytesPerSec: number | null;
}

export interface HostMetricsProcess {
  pid: number | null;
  name: string;
  cpuPct: number | null;
  rssBytes: number | null;
}

export interface HostMetricsLatest {
  nodeId: string;
  ts: number;
  isFresh: boolean;
  platform: string;
  intervalSec: number | null;
  cpuPct: number | null;
  cpuIowaitPct: number | null;
  cpuCount: number | null;
  load1: number | null;
  load5: number | null;
  load15: number | null;
  memTotalBytes: number | null;
  memAvailableBytes: number | null;
  memUsedPct: number | null;
  swapTotalBytes: number | null;
  swapUsedBytes: number | null;
  diskMaxUsedPct: number | null;
  disks: HostMetricsDisk[];
  netRxBytesPerSec: number | null;
  netTxBytesPerSec: number | null;
  netInterfaces: HostMetricsIface[];
  procsTotal: number | null;
  procsRunning: number | null;
  topProcesses: HostMetricsProcess[];
  uptimeSec: number | null;
}

/** JSON 列可能是 null、空串或（历史上）坏数据，解析失败一律退化成空列表。 */
function parseJsonList<T>(raw: string | null): T[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

type HostMetricsRowSelect = typeof schema.hostMetrics.$inferSelect;

function toLatest(row: HostMetricsRowSelect, now: number): HostMetricsLatest {
  return {
    nodeId: row.nodeId,
    ts: row.ts,
    isFresh: row.ts > now - HOST_METRICS_FRESH_SECONDS,
    platform: row.platform,
    intervalSec: row.intervalSec,
    cpuPct: row.cpuPct,
    cpuIowaitPct: row.cpuIowaitPct,
    cpuCount: row.cpuCount,
    load1: row.load1,
    load5: row.load5,
    load15: row.load15,
    memTotalBytes: row.memTotalBytes,
    memAvailableBytes: row.memAvailableBytes,
    memUsedPct: row.memUsedPct,
    swapTotalBytes: row.swapTotalBytes,
    swapUsedBytes: row.swapUsedBytes,
    diskMaxUsedPct: row.diskMaxUsedPct,
    disks: parseJsonList<HostMetricsDisk>(row.disksJson),
    netRxBytesPerSec: row.netRxBytesPerSec,
    netTxBytesPerSec: row.netTxBytesPerSec,
    netInterfaces: parseJsonList<HostMetricsIface>(row.netJson),
    procsTotal: row.procsTotal,
    procsRunning: row.procsRunning,
    topProcesses: parseJsonList<HostMetricsProcess>(row.topProcsJson),
    uptimeSec: row.uptimeSec,
  };
}

export async function getLatestHostMetrics(nodeId: string): Promise<HostMetricsLatest | null> {
  const [row] = await db
    .select()
    .from(schema.hostMetrics)
    .where(eq(schema.hostMetrics.nodeId, nodeId))
    .orderBy(desc(schema.hostMetrics.ts))
    .limit(1);
  return row ? toLatest(row, Math.floor(Date.now() / 1000)) : null;
}

/**
 * 所有节点各自的最新一行，**一条 SQL** 查完。
 * 节点列表每次渲染都要用它，不能学 getNodeProbeComparison() 逐节点循环。
 * 子查询按 node_id 分组取最大时间戳，正好走 idx_host_metrics_node_ts。
 */
export async function getLatestHostMetricsByNode(): Promise<Map<string, HostMetricsLatest>> {
  const now = Math.floor(Date.now() / 1000);
  const latest = db
    .select({
      nodeId: schema.hostMetrics.nodeId,
      ts: sql<number>`MAX(${schema.hostMetrics.ts})`.as("max_ts"),
    })
    .from(schema.hostMetrics)
    .groupBy(schema.hostMetrics.nodeId)
    .as("latest");

  const rows = await db
    .select()
    .from(schema.hostMetrics)
    .innerJoin(
      latest,
      and(eq(schema.hostMetrics.nodeId, latest.nodeId), eq(schema.hostMetrics.ts, latest.ts)),
    );

  const map = new Map<string, HostMetricsLatest>();
  for (const { host_metrics: row } of rows) {
    const existing = map.get(row.nodeId);
    if (existing && existing.ts >= row.ts) continue;
    map.set(row.nodeId, toLatest(row, now));
  }
  return map;
}

export async function getHostMetricSeries(nodeId: string, sinceTs: number): Promise<HostMetricPoint[]> {
  return db
    .select({
      ts: schema.hostMetrics.ts,
      cpuPct: schema.hostMetrics.cpuPct,
      memUsedPct: schema.hostMetrics.memUsedPct,
      diskMaxUsedPct: schema.hostMetrics.diskMaxUsedPct,
      load1: schema.hostMetrics.load1,
      netRxBytesPerSec: schema.hostMetrics.netRxBytesPerSec,
      netTxBytesPerSec: schema.hostMetrics.netTxBytesPerSec,
    })
    .from(schema.hostMetrics)
    .where(and(eq(schema.hostMetrics.nodeId, nodeId), gte(schema.hostMetrics.ts, sinceTs)))
    .orderBy(asc(schema.hostMetrics.ts));
}
