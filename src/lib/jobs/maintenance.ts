import { and, eq, isNotNull, isNull, lt, or } from "drizzle-orm";
import { db, schema } from "@/lib/db";

const DAY = 86_400;

/**
 * 每小时清理过期数据（未恢复的事件保留，直到恢复后按其开始时间过期）：
 * 原始探测 30 天、事件 90 天、GFW/三网 180 天、SSL 快照 1 年、告警日志 90 天、
 * 对外通知事件流 90 天、安全审计 180 天、主机指标 14 天。
 *
 * 另外把连续 30 天未上报的远程探测节点自动停用，避免僵尸节点长期留在节点列表里；
 * 只停用不删除，节点历史数据和 Token 都保留，管理员在 `/nodes` 可随时重新启用。
 * 内置节点 `__local__` 永不停用。
 */
export async function runMaintenance(): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await db.delete(schema.probeResults).where(lt(schema.probeResults.ts, now - 30 * DAY));
  await db.delete(schema.incidents).where(
    and(isNotNull(schema.incidents.resolvedAt), lt(schema.incidents.startedAt, now - 90 * DAY)),
  );
  await db.delete(schema.gfwChecks).where(lt(schema.gfwChecks.ts, now - 180 * DAY));
  await db.delete(schema.routeChecks).where(lt(schema.routeChecks.ts, now - 180 * DAY));
  await db.delete(schema.sslChecks).where(lt(schema.sslChecks.ts, now - 365 * DAY));
  await db.delete(schema.alertsLog).where(lt(schema.alertsLog.ts, now - 90 * DAY));
  // 与 alerts_log 同口径：外部机器人长期离线也不该让事件流无限增长。
  await db.delete(schema.notificationOutbox).where(lt(schema.notificationOutbox.ts, now - 90 * DAY));
  await db.delete(schema.securityAuditLog).where(lt(schema.securityAuditLog.ts, now - 180 * DAY));
  // 主机指标采样密度是探测的 5 倍（每分钟一行，约 1.15 MB/天/节点），保留期相应更短。
  await db.delete(schema.hostMetrics).where(lt(schema.hostMetrics.ts, now - 14 * DAY));
  await db.delete(schema.hostAlerts).where(
    and(isNotNull(schema.hostAlerts.resolvedAt), lt(schema.hostAlerts.startedAt, now - 90 * DAY)),
  );
  // 连续 30 天未上报的远程探测节点自动停用；内置节点 __local__ 永不停用。
  // 使用 Drizzle 查询而非原始 SQL，避免 SQLite（0/1）和 PG（TRUE/FALSE）布尔值不兼容。
  await db.update(schema.probeNodes)
    .set({ enabled: false })
    .where(
      and(
        eq(schema.probeNodes.isBuiltin, false),
        eq(schema.probeNodes.enabled, true),
        or(
          isNull(schema.probeNodes.lastSeenAt),
          lt(schema.probeNodes.lastSeenAt, now - 30 * DAY),
        ),
        lt(schema.probeNodes.registeredAt, now - 30 * DAY),
      ),
    );
  await db.delete(schema.statusSubscribers)
    .where(
      and(
        eq(schema.statusSubscribers.confirmed, false),
        lt(schema.statusSubscribers.createdAt, now - 7 * DAY),
      ),
    );
}
