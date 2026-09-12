import { and, desc, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { mapWithConcurrency } from "@/lib/concurrency";
import { errorText } from "@/lib/errors";
import { runProbeForTarget } from "@/lib/probes/dispatch";
import { sendAlert } from "@/lib/alerts";

const PROBE_CONCURRENCY = 8;

/** 每轮探测：对所有启用目标并发探测一次并落库 */
export async function runProbeCycle(): Promise<void> {
  const list = db
    .select()
    .from(schema.targets)
    .where(eq(schema.targets.enabled, true))
    .all();
  if (list.length === 0) return;

  await mapWithConcurrency(list, PROBE_CONCURRENCY, async (target) => {
    const ts = Math.floor(Date.now() / 1000);
    let outcome;
    try {
      outcome = await runProbeForTarget(target);
    } catch (err) {
      outcome = { ok: false, latencyMs: null, error: errorText(err) };
    }
    db.insert(schema.probeResults)
      .values({
        targetId: target.id,
        ts,
        method: target.checkMethod,
        ok: outcome.ok,
        latencyMs: outcome.latencyMs,
        error: outcome.error ?? null,
      })
      .run();
  });

  await reconcileDownIncidents();
}

/** 根据最近探测结果开/合宕机事件，并在状态翻转时发送告警 */
export async function reconcileDownIncidents(): Promise<void> {
  const list = db.select().from(schema.targets).all();
  const now = Math.floor(Date.now() / 1000);

  for (const target of list) {
    const recent = db
      .select({ ok: schema.probeResults.ok, error: schema.probeResults.error })
      .from(schema.probeResults)
      .where(eq(schema.probeResults.targetId, target.id))
      .orderBy(desc(schema.probeResults.ts))
      .limit(3)
      .all();
    const isDown = recent.length >= 3 && recent.every((r) => !r.ok);
    const open = db
      .select()
      .from(schema.incidents)
      .where(
        and(
          eq(schema.incidents.targetId, target.id),
          eq(schema.incidents.kind, "down"),
          isNull(schema.incidents.resolvedAt),
        ),
      )
      .get();

    if (isDown && !open) {
      const lastError = recent.find((r) => r.error)?.error ?? null;
      db.insert(schema.incidents)
        .values({
          targetId: target.id,
          kind: "down",
          summary: lastError ?? "连续 3 次探测失败",
          startedAt: now,
        })
        .run();
      await sendAlert({
        title: `🔴 ${target.name} 不可用`,
        body: `${target.host}:${target.port} 连续 3 次探测失败${lastError ? `：${lastError}` : ""}`,
        dedupKey: `down:open:${target.id}:${now}`,
        dedupWindowSec: 3600,
      });
    } else if (!isDown && open && recent[0]?.ok) {
      db.update(schema.incidents)
        .set({ resolvedAt: now })
        .where(eq(schema.incidents.id, open.id))
        .run();
      await sendAlert({
        title: `🟢 ${target.name} 已恢复`,
        body: `${target.host}:${target.port} 恢复可达，本次故障持续 ${Math.max(1, Math.round((now - open.startedAt) / 60))} 分钟`,
        dedupKey: `down:resolved:${open.id}`,
        dedupWindowSec: 3600,
      });
    }
  }
}
