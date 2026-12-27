import { and, eq, exists, gt, isNotNull, isNull, notExists, sql } from "drizzle-orm";
import type { TargetAlertKind } from "@/lib/alert-rules";
import { db, schema, sqlite, type Target } from "@/lib/db";
import { getRecentLocalProbes } from "@/lib/queries";

const { targets, incidents } = schema;

/** 手动探测和定时探测可能交错完成。判定事件时，用同一条 SQL 确认样本仍排在最前。 */
function stillLatest(target: Target, probeId: number) {
  const recent = getRecentLocalProbes(target, 1, Math.floor(Date.now() / 1000)).as("recent");
  return exists(db.select({ id: recent.id }).from(recent).where(eq(recent.id, probeId)));
}

function activeCheck(target: Target, kind: TargetAlertKind, probeId?: number) {
  const key = kind === "down" ? "probeRevision" : kind === "ssl" ? "sslRevision" : "gfwRevision";
  return and(
    eq(targets.id, target.id),
    eq(targets.enabled, true),
    eq(targets[key], target[key]),
    // 调整超时和重试不清空历史状态，但不能再用旧参数下的在途结果触发告警。
    kind === "down" ? and(eq(targets.timeoutMs, target.timeoutMs), eq(targets.retries, target.retries)) : undefined,
    probeId === undefined ? undefined : stillLatest(target, probeId),
    kind === "ssl" ? eq(targets.sslMonitor, true) : undefined,
  );
}

/** 网络请求期间目标可能已被修改或停用。复读时也取得最新静默和维护设置。 */
export async function currentCheckTarget(
  checked: Target, kind: TargetAlertKind, incidentId?: number | null, phase: "open" | "resolved" = "open",
): Promise<Target | undefined> {
  const sameKind = and(eq(incidents.targetId, checked.id), eq(incidents.kind, kind));
  const [current] = await db.select().from(targets).where(and(
    activeCheck(checked, kind),
    incidentId == null ? undefined : exists(db.select({ id: incidents.id }).from(incidents).where(and(
      sameKind, eq(incidents.id, incidentId),
      phase === "resolved" ? isNotNull(incidents.resolvedAt) : isNull(incidents.resolvedAt),
    ))),
    // 同秒复发也按编号排序。新事件即使又已关闭，也不应再发上一次的恢复。
    phase === "resolved" && incidentId != null ? notExists(db.select({ id: incidents.id }).from(incidents)
      .where(and(sameKind, gt(incidents.id, incidentId)))) : undefined,
  )).limit(1);
  return current;
}

export async function findOpenIncident(target: Target, kind: TargetAlertKind, probeId?: number) {
  const [open] = await db.select().from(incidents).where(and(
    eq(incidents.targetId, target.id),
    eq(incidents.kind, kind),
    isNull(incidents.resolvedAt),
    exists(db.select({ id: targets.id }).from(targets).where(activeCheck(target, kind, probeId))),
  )).limit(1);
  return open;
}

/** 单条语句内校验当前配置再开事件。PG 锁住匹配的目标行，与并发编辑串行。 */
export async function openIncident(
  target: Target, kind: TargetAlertKind, summary: string, startedAt: number, probeId?: number,
): Promise<{ id: number } | undefined> {
  const query = sql`
    INSERT INTO incidents (target_id, kind, summary, started_at)
    SELECT id, ${kind}, ${summary}, ${startedAt} FROM targets
    WHERE ${activeCheck(target, kind, probeId)} ${sqlite ? sql`` : sql`FOR SHARE`}
    ON CONFLICT DO NOTHING RETURNING id`;
  type Row = { id: number };
  if (sqlite) return db.get<Row>(query);
  const rows: Row[] = await db.execute(query);
  return rows[0];
}

/** 只有成功关闭进行中事件的调用方可以发出恢复通知。 */
export async function resolveIncident(
  id: number, now: number, down?: { target: Target; probeId: number },
): Promise<boolean> {
  // 改恢复阈值不换探测版本。关闭时校验实际用于判定的阈值，变更后留给下一轮重新判断。
  const canRecover = down && and(
    eq(incidents.targetId, down.target.id),
    eq(incidents.kind, "down"),
    sql`exists (select 1 from targets where ${and(
      activeCheck(down.target, "down", down.probeId),
      eq(targets.recoveryThreshold, down.target.recoveryThreshold),
    )} ${sqlite ? sql`` : sql`FOR SHARE`})`,
  );
  const [resolved] = await db.update(incidents)
    .set({ resolvedAt: now })
    .where(and(eq(incidents.id, id), isNull(incidents.resolvedAt), canRecover))
    .returning({ id: incidents.id });
  return resolved !== undefined;
}
