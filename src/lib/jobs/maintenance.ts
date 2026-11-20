import { and, isNotNull, lt } from "drizzle-orm";
import { db, schema } from "@/lib/db";

const DAY = 86_400;

/**
 * 每小时清理过期数据（未恢复的事件保留，直到恢复后按其开始时间过期）：
 * 探测原始数据 30 天、事件与通知 90 天、GFW 和安全审计 180 天、SSL 快照 1 年。
 */
export async function runMaintenance(): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await db.delete(schema.probeResults).where(lt(schema.probeResults.ts, now - 30 * DAY));
  await db.delete(schema.incidents).where(
    and(isNotNull(schema.incidents.resolvedAt), lt(schema.incidents.startedAt, now - 90 * DAY)),
  );
  await db.delete(schema.gfwChecks).where(lt(schema.gfwChecks.ts, now - 180 * DAY));
  await db.delete(schema.sslChecks).where(lt(schema.sslChecks.ts, now - 365 * DAY));
  await db.delete(schema.alertsLog).where(lt(schema.alertsLog.ts, now - 90 * DAY));
  // 与 alerts_log 同口径：外部机器人长期离线也不该让事件流无限增长。
  await db.delete(schema.notificationOutbox).where(lt(schema.notificationOutbox.ts, now - 90 * DAY));
  await db.delete(schema.securityAuditLog).where(lt(schema.securityAuditLog.ts, now - 180 * DAY));
}
