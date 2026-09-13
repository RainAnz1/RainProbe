import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";

/**
 * 目标停用后不应继续显示进行中的故障；关闭 SSL 监控时也应结束 SSL 事件。
 * 返回本次关闭的事件数量。
 */
export function resolveIncidentsForTargetSettings(
  targetId: number,
  settings: { enabled: boolean; sslMonitor: boolean },
  now = Math.floor(Date.now() / 1000),
): number {
  if (settings.enabled && settings.sslMonitor) return 0;

  const filter = settings.enabled
    ? and(
        eq(schema.incidents.targetId, targetId),
        eq(schema.incidents.kind, "ssl"),
        isNull(schema.incidents.resolvedAt),
      )
    : and(eq(schema.incidents.targetId, targetId), isNull(schema.incidents.resolvedAt));

  return db.update(schema.incidents).set({ resolvedAt: now }).where(filter).run().changes;
}
