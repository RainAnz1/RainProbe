import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";

/**
 * 目标停用后不应继续显示进行中的故障；关闭 SSL 监控时也应结束 SSL 事件。
 * 返回本次关闭的事件数量。
 */
export async function resolveIncidentsForTargetSettings(
  targetId: number,
  settings: { enabled: boolean; sslMonitor: boolean },
  now = Math.floor(Date.now() / 1000),
): Promise<number> {
  if (settings.enabled && settings.sslMonitor) return 0;

  const filter = settings.enabled
    ? and(
        eq(schema.incidents.targetId, targetId),
        eq(schema.incidents.kind, "ssl"),
        isNull(schema.incidents.resolvedAt),
      )
    : and(eq(schema.incidents.targetId, targetId), isNull(schema.incidents.resolvedAt));

  const closed = await db.update(schema.incidents).set({ resolvedAt: now }).where(filter).returning({ id: schema.incidents.id });
  return closed.length;
}

/** 只有成功关闭进行中事件的调用方可以发出恢复通知。 */
export async function resolveIncident(id: number, now: number): Promise<boolean> {
  const [resolved] = await db.update(schema.incidents)
    .set({ resolvedAt: now })
    .where(and(eq(schema.incidents.id, id), isNull(schema.incidents.resolvedAt)))
    .returning({ id: schema.incidents.id });
  return resolved !== undefined;
}
