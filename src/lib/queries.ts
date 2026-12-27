import { and, asc, count, desc, eq, exists, gte, isNotNull, isNull, lte, sql } from "drizzle-orm";
import type { TargetAlertKind } from "@/lib/alert-rules";
import { db, dbReady, schema } from "@/lib/db";
import type { Target } from "@/lib/db";
import type { ProbeQuality } from "@/lib/probe-quality";
import { readProbeSettings } from "@/lib/probe-settings";
import { classifyProbeError, type ProbeErrorKind } from "@/lib/probes/probe-error";
import type { SslStatus } from "@/lib/probes/ssl";
import { RANGE_SECONDS, uptimeFromCounts } from "@/lib/stats";

export type TargetStatus = "pending" | "up" | "degraded" | "down";
export type MonitoringStatus = TargetStatus | "recovering" | "stale" | "disabled";

export interface TargetTag {
  id: number;
  name: string;
}

export interface TargetWithStatus {
  target: Target;
  /** 保留原 API 的探测结果，当前监控状态另计停用、过期和恢复确认。 */
  status: TargetStatus;
  monitoringStatus: MonitoringStatus;
  recoveryCount: number | null;
  lastErrorKind: ProbeErrorKind | null;
  tags: TargetTag[];
  lastLatencyMs: number | null;
  lastProbeTs: number | null;
  uptime24h: number | null;
  quality24h: Pick<ProbeQuality, "total" | "failed" | "retried" | "firstTryPct" | "avgLatencyMs">;
  sslDaysLeft: number | null;
  sslNotAfter: number | null;
  sslStatus: SslStatus | null;
  gfwVerdict: string | null;
  hasOpenIncident: boolean;
}

// 旧数据库含远程样本，读取监控数据时只取部署机的历史与新结果。
export const LOCAL_PROBE_NODE_ID = "__local__";

type ProbeStatus = { ok: boolean; retryCount?: number };

export function isCleanProbe(probe: ProbeStatus): boolean {
  return probe.ok && !probe.retryCount;
}

export function statusFromRecentProbes(
  recent: ProbeStatus[],
  recoveryThreshold = 1,
  hasOpenDownIncident = false,
): TargetStatus {
  if (recent.length === 0) return "pending";
  if (!recent[0].ok) return "down";
  if (!isCleanProbe(recent[0])) return "degraded";
  if (hasOpenDownIncident && !hasRecoveredFromProbes(recent, recoveryThreshold)) return "degraded";
  return "up";
}

export function hasRecoveredFromProbes(recent: ProbeStatus[], threshold: number): boolean {
  return recent.length >= threshold && recent.slice(0, threshold).every(isCleanProbe);
}

/** 公开页与管理面板使用同一时间口径。过期只影响展示，不推断故障或恢复。 */
export function probeSnapshot(
  recent: (ProbeStatus & { ts: number })[],
  options: { recoveryThreshold: number; hasOpenDownIncident: boolean; now: number; intervalMinutes: number },
) {
  const { recoveryThreshold, hasOpenDownIncident, now, intervalMinutes } = options;
  const status = statusFromRecentProbes(recent, recoveryThreshold, hasOpenDownIncident);
  const last = recent[0];
  if (last && now - last.ts > intervalMinutes * 60 * 3) {
    return { status, monitoringStatus: "stale" as const, recoveryCount: null };
  }
  // 下调恢复阈值后，即使现有样本已达标，也要等下一轮探测实际关闭事件。
  if (hasOpenDownIncident && last && isCleanProbe(last)) {
    const firstProblem = recent.findIndex((sample) => !isCleanProbe(sample));
    const recoveryCount = Math.min(recoveryThreshold, firstProblem === -1 ? recent.length : firstProblem);
    return { status, monitoringStatus: "recovering" as const, recoveryCount };
  }
  return { status, monitoringStatus: status, recoveryCount: null };
}

export function getRecentLocalProbes(target: Pick<Target, "id" | "probeRevision">, limit: number, at: number) {
  return db
    .select()
    .from(schema.probeResults)
    .where(and(
      eq(schema.probeResults.targetId, target.id),
      eq(schema.probeResults.revision, target.probeRevision),
      eq(schema.probeResults.nodeId, LOCAL_PROBE_NODE_ID),
      lte(schema.probeResults.ts, at),
    ))
    .orderBy(desc(schema.probeResults.ts), desc(schema.probeResults.id))
    .limit(limit);
}

export async function getTargetById(id: number): Promise<Target | undefined> {
  await dbReady;
  const [row] = await db.select().from(schema.targets).where(eq(schema.targets.id, id)).limit(1);
  return row;
}

/** 供包含 targets 的外层查询关联当前版本最新的本机探测。 */
export function latestLocalProbeId(now: number) {
  const { targets: t, probeResults: p } = schema;
  return db.select({ id: p.id }).from(p).where(and(
    eq(p.targetId, t.id), eq(p.nodeId, LOCAL_PROBE_NODE_ID), eq(p.revision, t.probeRevision), lte(p.ts, now),
  )).orderBy(desc(p.ts), desc(p.id)).limit(1);
}

/** 连接事件保留首次异常原文，当前状态只看尚未结束事件对应的最新本机样本。 */
export async function getIncidentLists(now: number, intervalMinutes = readProbeSettings().intervalMinutes) {
  await dbReady;
  const { incidents: i, targets: t, probeResults: p } = schema;
  const fields = {
    id: i.id, name: t.name, targetId: t.id, summary: i.summary, kind: i.kind, start: i.startedAt, end: i.resolvedAt,
  };
  const [active, recent] = await Promise.all([
    db.select({
      ...fields, enabled: t.enabled, threshold: t.recoveryThreshold,
      last: { id: p.id, ts: p.ts, ok: p.ok, retryCount: p.retryCount, errorKind: p.errorKind, error: p.error },
    }).from(i).innerJoin(t, eq(i.targetId, t.id))
      .leftJoin(p, and(eq(i.kind, "down"), eq(p.id, latestLocalProbeId(now))))
      .where(isNull(i.resolvedAt)).orderBy(desc(i.startedAt), desc(i.id)),
    db.select(fields).from(i).innerJoin(t, eq(i.targetId, t.id))
      .where(isNotNull(i.resolvedAt)).orderBy(desc(i.resolvedAt), desc(i.id)).limit(100),
  ]);
  return {
    active: active.map(({ enabled, threshold, last, ...row }) => {
      const connection = row.kind === "down" ? {
        status: enabled ? probeSnapshot(last ? [last] : [], {
          recoveryThreshold: threshold, hasOpenDownIncident: true, now, intervalMinutes,
        }).monitoringStatus : "disabled" as const,
        ts: last?.ts ?? null,
        errorKind: last && !last.ok ? last.errorKind ?? classifyProbeError(last.error) : null,
      } : null;
      return { ...row, connection };
    }),
    recent: recent.map((row) => ({ ...row, connection: null })),
  };
}

/** 关联外层 targets 行，SQLite 的 0/1 和 PostgreSQL 的布尔值统一为 boolean。 */
export function hasOpenIncident(kind?: TargetAlertKind) {
  const { incidents: i, targets: t } = schema;
  return exists(db.select({ id: i.id }).from(i).where(and(
    eq(i.targetId, t.id), isNull(i.resolvedAt), kind ? eq(i.kind, kind) : undefined,
  ))).mapWith(Boolean);
}

/** 从每个目标的时间索引取最新行，不对全部历史做窗口排序。 */
function latestChecks(now: number) {
  const { targets: t, probeResults: p, sslChecks: s, gfwChecks: g } = schema;
  const latestSsl = db.select({ id: s.id }).from(s).where(and(
    eq(s.targetId, t.id), eq(s.revision, t.sslRevision), lte(s.ts, now),
  )).orderBy(desc(s.ts), desc(s.id)).limit(1);
  const latestGfw = db.select({ id: g.id }).from(g).where(and(
    eq(g.targetId, t.id), eq(g.nodeId, LOCAL_PROBE_NODE_ID), eq(g.revision, t.gfwRevision), lte(g.ts, now),
  )).orderBy(desc(g.ts), desc(g.id)).limit(1);
  return db.select({
    target: t,
    last: { id: p.id, ts: p.ts, ok: p.ok, retryCount: p.retryCount, latencyMs: p.latencyMs, errorKind: p.errorKind, error: p.error },
    sslDaysLeft: s.daysLeft,
    sslNotAfter: s.notAfter,
    sslStatus: s.status,
    gfwVerdict: g.verdict,
    hasOpenIncident: hasOpenIncident(),
    hasOpenDownIncident: hasOpenIncident("down"),
  }).from(t)
    .leftJoin(p, eq(p.id, latestLocalProbeId(now)))
    .leftJoin(s, eq(s.id, latestSsl))
    .leftJoin(g, eq(g.id, latestGfw))
    .orderBy(t.groupName, t.name, t.id);
}

/** 只有正在等待多次成功确认的目标需要多行数据。各子查询保留独立的排序和 LIMIT。 */
async function recoverySamples(targets: Target[], now: number) {
  const groups = new Map<number, (typeof schema.probeResults.$inferSelect)[]>();
  const batchSize = 100;
  for (let offset = 0; offset < targets.length; offset += batchSize) {
    const [first, ...rest] = targets.slice(offset, offset + batchSize).map((target) =>
      db.select().from(getRecentLocalProbes(target, target.recoveryThreshold, now).as("recent")),
    );
    for (const query of rest) first.unionAll(query);
    for (const sample of await first) {
      const group = groups.get(sample.targetId) ?? [];
      group.push(sample);
      groups.set(sample.targetId, group);
    }
  }
  for (const group of groups.values()) group.sort((a, b) => b.ts - a.ts || b.id - a.id);
  return groups;
}

type CurrentTarget = Omit<TargetWithStatus, "tags" | "uptime24h" | "quality24h">;

async function currentTargets(now: number, intervalMinutes: number): Promise<CurrentTarget[]> {
  const rows = await latestChecks(now);
  const recovering = rows
    .filter(({ target, last, hasOpenDownIncident }) =>
      hasOpenDownIncident && target.recoveryThreshold > 1 && last && isCleanProbe(last))
    .map((row) => row.target);
  const samples = await recoverySamples(recovering, now);
  return rows.map(({ target, last, hasOpenDownIncident, ...checks }) => {
    const recent = samples.get(target.id) ?? (last ? [last] : []);
    const snapshot = probeSnapshot(recent, {
      recoveryThreshold: target.recoveryThreshold, hasOpenDownIncident, now, intervalMinutes,
    });
    const latest = recent[0];
    return {
      target,
      ...checks,
      status: snapshot.status,
      monitoringStatus: target.enabled ? snapshot.monitoringStatus : "disabled",
      recoveryCount: target.enabled ? snapshot.recoveryCount : null,
      lastErrorKind: latest && !latest.ok ? latest.errorKind ?? classifyProbeError(latest.error) : null,
      lastLatencyMs: latest?.ok ? latest.latencyMs : null,
      lastProbeTs: latest?.ts ?? null,
    };
  });
}

async function tagsByTargetId() {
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

  return tagsByTarget;
}

/** 保留此前配置的历史样本，按目标汇总，空目标不计入探测次数。 */
async function uptimeByTargetId(now: number) {
  const { targets: t, probeResults: p } = schema;
  const counts = await db.select({
    id: t.id,
    total: count(p.id),
    good: sql<number>`count(case when ${p.ok} then 1 end)`.mapWith(Number),
    retried: sql<number>`count(case when ${p.ok} and ${p.retryCount} > 0 then 1 end)`.mapWith(Number),
    avgLatencyMs: sql<number | null>`round(avg(case when ${p.ok} then ${p.latencyMs} end))`.mapWith(Number),
  }).from(t).leftJoin(p, and(
    eq(p.targetId, t.id), eq(p.nodeId, LOCAL_PROBE_NODE_ID), lte(p.revision, t.probeRevision),
    gte(p.ts, now - RANGE_SECONDS["24h"]), lte(p.ts, now),
  )).groupBy(t.id);
  return new Map(counts.map((r) => [r.id, r]));
}

export async function getTargetsWithStatus(
  now = Math.floor(Date.now() / 1000),
  intervalMinutes = readProbeSettings().intervalMinutes,
): Promise<TargetWithStatus[]> {
  await dbReady;
  const [rows, tags, uptime] = await Promise.all([
    currentTargets(now, intervalMinutes), tagsByTargetId(), uptimeByTargetId(now),
  ]);
  return rows.map((row) => {
    const { total = 0, good = 0, retried = 0, avgLatencyMs = null } = uptime.get(row.target.id) ?? {};
    return {
      ...row,
      tags: tags.get(row.target.id) ?? [],
      uptime24h: uptimeFromCounts(good, total),
      quality24h: {
        total, failed: total - good, retried,
        firstTryPct: uptimeFromCounts(good - retried, total),
        avgLatencyMs,
      },
    };
  });
}

export async function getOverviewSummary(now: number) {
  await dbReady;
  return summarize(await currentTargets(now, readProbeSettings().intervalMinutes));
}

export function summarize(rows: CurrentTarget[]) {
  const summary = {
    total: rows.length,
    up: 0,
    down: 0,
    degraded: 0,
    recovering: 0,
    pending: 0,
    stale: 0,
    disabled: 0,
    sslExpiring: 0,
    gfwSuspected: 0,
  };
  for (const row of rows) {
    summary[row.monitoringStatus]++;
    if (!row.target.enabled) continue;
    if (row.target.sslMonitor && row.sslDaysLeft !== null && row.sslDaysLeft <= 30) summary.sslExpiring++;
    if (row.gfwVerdict === "suspected_blocked") summary.gfwSuspected++;
  }
  return summary;
}
