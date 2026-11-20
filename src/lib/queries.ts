import { and, asc, desc, eq, gte, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Target } from "@/lib/db";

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

export async function getRecentLocalProbes(targetId: number, limit: number) {
  return db
    .select()
    .from(schema.probeResults)
    .where(and(eq(schema.probeResults.targetId, targetId), eq(schema.probeResults.nodeId, LOCAL_PROBE_NODE_ID)))
    .orderBy(desc(schema.probeResults.ts), desc(schema.probeResults.id))
    .limit(limit);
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
    const recent = await getRecentLocalProbes(t.id, t.recoveryThreshold);
    const dayProbes = await db
      .select({ ok: schema.probeResults.ok })
      .from(schema.probeResults)
      .where(and(eq(schema.probeResults.targetId, t.id), eq(schema.probeResults.nodeId, LOCAL_PROBE_NODE_ID), gte(schema.probeResults.ts, dayAgo)));
    const [lastSsl] = await db
      .select()
      .from(schema.sslChecks)
      .where(eq(schema.sslChecks.targetId, t.id))
      .orderBy(desc(schema.sslChecks.ts))
      .limit(1);
    const [lastGfw] = await db
      .select()
      .from(schema.gfwChecks)
      .where(and(eq(schema.gfwChecks.targetId, t.id), eq(schema.gfwChecks.nodeId, LOCAL_PROBE_NODE_ID)))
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
      (r) => r.gfwVerdict === "suspected_blocked",
    ).length,
  };
}
