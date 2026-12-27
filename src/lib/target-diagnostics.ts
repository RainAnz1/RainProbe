import { and, desc, eq, isNull, lt, lte, or } from "drizzle-orm";
import { db, dbReady, schema, type Target } from "@/lib/db";
import { getRecentLocalProbes, LOCAL_PROBE_NODE_ID } from "@/lib/queries";
import { getTargetTags } from "@/lib/tags";

async function certificateChecks(target: Target, now: number) {
  const s = schema.sslChecks;
  const current = and(eq(s.targetId, target.id), eq(s.revision, target.sslRevision));
  const order = [desc(s.ts), desc(s.id)];
  const rows = await db.select().from(s)
    .where(and(current, lte(s.ts, now)))
    .orderBy(...order).limit(1);
  const latest = rows.at(0);
  if (!target.sslMonitor || !latest || (latest.retrieved && !latest.fingerprint256)) {
    return { latest, previous: null };
  }

  // 只对照上一次读到证书的检查。即使同秒有新写入，也不能将它当作历史记录。
  const [previous] = await db.select({
    ts: s.ts, status: s.status, issuer: s.issuer, notAfter: s.notAfter, fingerprint256: s.fingerprint256,
  }).from(s).where(and(
    current,
    eq(s.retrieved, true),
    or(lt(s.ts, latest.ts), and(eq(s.ts, latest.ts), lt(s.id, latest.id))),
  )).orderBy(...order).limit(1);

  if (latest.retrieved && (!previous?.fingerprint256 || latest.fingerprint256 === previous.fingerprint256)) {
    return { latest, previous: null };
  }
  return { latest, previous: previous ?? null };
}

export type CertificateChecks = Awaited<ReturnType<typeof certificateChecks>>;

/** 详情页的当前检查按配置版本隔离。事件列表仍可回溯目标的全部配置。 */
export async function getTargetDiagnostics(target: Target, now: number) {
  await dbReady;
  const { gfwChecks: g, incidents: i } = schema;
  const [targetTags, recent, certificates, reachability, incidentRows, openConnections] = await Promise.all([
    getTargetTags(target.id),
    getRecentLocalProbes(target, Math.max(10, target.recoveryThreshold), now),
    certificateChecks(target, now),
    db.select().from(g).where(and(
      eq(g.targetId, target.id), eq(g.revision, target.gfwRevision),
      eq(g.nodeId, LOCAL_PROBE_NODE_ID), lte(g.ts, now),
    )).orderBy(desc(g.ts), desc(g.id)).limit(1),
    db.select().from(i).where(eq(i.targetId, target.id))
      .orderBy(desc(i.startedAt), desc(i.id)).limit(10),
    // 尚未恢复的连接事件可能早于最近十条事件。
    db.select({ id: i.id, startedAt: i.startedAt, summary: i.summary }).from(i)
      .where(and(eq(i.targetId, target.id), eq(i.kind, "down"), isNull(i.resolvedAt)))
      .limit(1),
  ]);
  return {
    targetTags, recent, certificates, incidentRows,
    lastGfw: reachability.at(0),
    openDownIncidentRow: openConnections.at(0),
  };
}
