import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Target } from "@/lib/db";
import { mapWithConcurrency } from "@/lib/concurrency";
import { errorText } from "@/lib/errors";
import { runProbeForTarget } from "@/lib/probes/dispatch";
import { classifyProbeError } from "@/lib/probes/probe-error";
import type { PingOutcome } from "@/lib/probes/tcp";
import { sendTargetAlert } from "@/lib/alerts";
import { escalateSustainedIncident } from "@/lib/jobs/escalation";

const PROBE_CONCURRENCY = 8;
const NODE_ACTIVE_SECONDS = 600;

/** 仅在真正发出升级通知时调用，避免每轮都多一次统计查询。 */
async function countFailedProbesSince(targetId: number, startedAt: number): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`count(*)` })
    .from(schema.probeResults)
    .where(
      and(
        eq(schema.probeResults.targetId, targetId),
        gte(schema.probeResults.ts, startedAt),
        eq(schema.probeResults.ok, false),
      ),
    )
    .limit(1);
  return Number(row?.total ?? 0);
}

/** 每轮探测：对所有启用目标并发探测一次并落库 */
export async function runProbeCycle(): Promise<void> {
  const list: Target[] = await db
    .select()
    .from(schema.targets)
    .where(eq(schema.targets.enabled, true));
  if (list.length === 0) return;

  await mapWithConcurrency(list, PROBE_CONCURRENCY, async (target) => {
    const ts = Math.floor(Date.now() / 1000);
    let outcome: PingOutcome;
    try {
      outcome = await runProbeForTarget(target);
    } catch (err) {
      const error = errorText(err);
      outcome = { ok: false, latencyMs: null, error, errorKind: classifyProbeError(error) };
    }
    await db.insert(schema.probeResults)
      .values({
        targetId: target.id,
        ts,
        method: target.checkMethod,
        ok: outcome.ok,
        latencyMs: outcome.latencyMs,
        error: outcome.error ?? null,
        errorKind: outcome.ok ? null : (outcome.errorKind ?? classifyProbeError(outcome.error)),
        nodeId: "__local__",
      });
  });

  await reconcileDownIncidents();
}

/**
 * 根据最近探测结果开/合宕机事件。
 * 告警去重键绑定事件 id：事件存续期内若所有渠道都发送失败，会在后续每轮自动重试；
 * 一旦某个渠道发送成功，30 天窗口内不再重复通知。
 */
export async function reconcileDownIncidents(): Promise<void> {
  const list: Target[] = await db
    .select()
    .from(schema.targets)
    .where(eq(schema.targets.enabled, true));
  for (const target of list) {
    await reconcileDownIncident(target);
  }
}

/** 只刷新一个目标，供”立即探测”接口使用，避免扫描和告警其他目标。 */
export async function reconcileDownIncident(target: Target): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const recentLimit = Math.max(3, target.recoveryThreshold);

  // 多节点：查询活跃节点，对每个节点分别取最近探测结果
  const activeNodeIds = (await db
    .select({ id: schema.probeNodes.id })
    .from(schema.probeNodes)
    .where(
      and(
        eq(schema.probeNodes.enabled, true),
        gte(schema.probeNodes.lastSeenAt, now - NODE_ACTIVE_SECONDS),
      ),
    )).map((n: { id: string }) => n.id);

  type RecentProbe = { ok: boolean; error: string | null };
  const nodeRecents: Array<{ nodeId: string; recent: RecentProbe[] }> = [];

  for (const nodeId of activeNodeIds) {
    // 必须限定时间窗：节点的 last_seen_at 会被任何 Agent 请求刷新（含主机指标上报），
    // 因此「节点活跃」不再等价于「该节点仍在探测」。没有这个过滤时，一个只上报主机指标、
    // 探测已停止的节点会一直供出陈旧的成功记录，让 isDown 恒为 false，宕机事件再也开不出来。
    const recent = await db
      .select({ ok: schema.probeResults.ok, error: schema.probeResults.error })
      .from(schema.probeResults)
      .where(
        and(
          eq(schema.probeResults.targetId, target.id),
          eq(schema.probeResults.nodeId, nodeId),
          gte(schema.probeResults.ts, now - NODE_ACTIVE_SECONDS * 2),
        ),
      )
      .orderBy(desc(schema.probeResults.ts))
      .limit(recentLimit);
    if (recent.length > 0) {
      nodeRecents.push({ nodeId, recent });
    }
  }

  // 无多节点数据时回退到不区分节点的查询（兼容迁移前数据）
  if (nodeRecents.length === 0) {
    const recent = await db
      .select({ ok: schema.probeResults.ok, error: schema.probeResults.error })
      .from(schema.probeResults)
      .where(eq(schema.probeResults.targetId, target.id))
      .orderBy(desc(schema.probeResults.ts))
      .limit(recentLimit);
    if (recent.length > 0) {
      nodeRecents.push({ nodeId: "__local__", recent });
    }
  }

  if (nodeRecents.length === 0) return;

  // isDown：所有有数据的节点最近 3 条都失败
  const isDown = nodeRecents.every(
    (nr) => nr.recent.length >= 3 && nr.recent.slice(0, 3).every((r) => !r.ok),
  );
  // hasRecovered：任一节点达到 recoveryThreshold 连续成功
  const hasRecovered = nodeRecents.some(
    (nr) =>
      nr.recent.length >= target.recoveryThreshold &&
      nr.recent.slice(0, target.recoveryThreshold).every((r) => r.ok),
  );

  const recent = nodeRecents.flatMap((nr) => nr.recent);
  const [open] = await db
    .select()
    .from(schema.incidents)
    .where(
      and(
        eq(schema.incidents.targetId, target.id),
        eq(schema.incidents.kind, "down"),
        isNull(schema.incidents.resolvedAt),
      ),
    )
    .limit(1);

  if (isDown) {
    let incidentId = open?.id;
    if (!incidentId) {
      const lastError = recent.find((r) => r.error)?.error ?? null;
      const [inserted] = await db
        .insert(schema.incidents)
        .values({
          targetId: target.id,
          kind: "down",
          summary: lastError ?? "连续 3 次探测失败",
          startedAt: now,
        })
        .returning({ id: schema.incidents.id });
      incidentId = inserted.id;
    }
    const lastError = recent.find((r) => r.error)?.error ?? null;
    await sendTargetAlert(target, "down", {
      title: `🔴 ${target.name} 不可用`,
      body: `${target.host}:${target.port} 连续 3 次探测失败${lastError ? `：${lastError}` : ""}`,
      dedupKey: `down:open:${incidentId}`,
      dedupWindowSec: 30 * 86_400,
      event: { kind: "down", action: "open", incidentId },
    }, now);
    // 新建事件的 startedAt 就是 now，时长为 0，不会触发升级。
    const startedAt = open?.startedAt ?? now;
    await escalateSustainedIncident(target, "down", { id: incidentId, startedAt }, now, async () =>
      `事件期间探测失败 ${await countFailedProbesSince(target.id, startedAt)} 次${lastError ? `，最近错误：${lastError}` : ""}`,
    );
  } else if (open && hasRecovered) {
    await db.update(schema.incidents)
      .set({ resolvedAt: now })
      .where(eq(schema.incidents.id, open.id));
    await sendTargetAlert(target, "down", {
      title: `🟢 ${target.name} 已恢复`,
      body: `${target.host}:${target.port} 已连续 ${target.recoveryThreshold} 次探测成功，本次故障持续 ${Math.max(1, Math.round((now - open.startedAt) / 60))} 分钟`,
      dedupKey: `down:resolved:${open.id}`,
      dedupWindowSec: 3600,
      event: { kind: "down", action: "resolved", incidentId: open.id },
    }, now);
  }
}
