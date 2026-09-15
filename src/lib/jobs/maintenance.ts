import { sql } from "drizzle-orm";
import { db } from "@/lib/db";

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
export function runMaintenance(): void {
  const now = Math.floor(Date.now() / 1000);
  db.run(sql`DELETE FROM probe_results WHERE ts < ${now - 30 * DAY}`);
  db.run(
    sql`DELETE FROM incidents WHERE resolved_at IS NOT NULL AND started_at < ${now - 90 * DAY}`,
  );
  db.run(sql`DELETE FROM gfw_checks WHERE ts < ${now - 180 * DAY}`);
  db.run(sql`DELETE FROM route_checks WHERE ts < ${now - 180 * DAY}`);
  db.run(sql`DELETE FROM ssl_checks WHERE ts < ${now - 365 * DAY}`);
  db.run(sql`DELETE FROM alerts_log WHERE ts < ${now - 90 * DAY}`);
  // 与 alerts_log 同口径：外部机器人长期离线也不该让事件流无限增长。
  db.run(sql`DELETE FROM notification_outbox WHERE ts < ${now - 90 * DAY}`);
  db.run(sql`DELETE FROM security_audit_log WHERE ts < ${now - 180 * DAY}`);
  // 主机指标采样密度是探测的 5 倍（每分钟一行，约 1.15 MB/天/节点），保留期相应更短。
  db.run(sql`DELETE FROM host_metrics WHERE ts < ${now - 14 * DAY}`);
  db.run(
    sql`UPDATE probe_nodes SET enabled = 0
        WHERE is_builtin = 0 AND enabled = 1
          AND (last_seen_at IS NULL OR last_seen_at < ${now - 30 * DAY})
          AND registered_at < ${now - 30 * DAY}`,
  );
}
