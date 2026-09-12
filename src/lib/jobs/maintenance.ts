import { sql } from "drizzle-orm";
import { db } from "@/lib/db";

const DAY = 86_400;

/**
 * 每小时维护：原始 5 分钟数据聚合为小时均值（幂等 upsert），并按保留策略清理：
 * 原始探测 30 天、小时聚合 1 年、GFW/三网 180 天、SSL 快照 1 年、告警日志 90 天。
 */
export function runMaintenance(): void {
  const now = Math.floor(Date.now() / 1000);
  const currentHour = Math.floor(now / 3600) * 3600;
  const from = currentHour - 30 * DAY;

  db.run(sql`
    INSERT OR REPLACE INTO aggregates_hourly (target_id, hour_ts, ok_count, fail_count, avg_latency_ms)
    SELECT target_id,
           (ts / 3600) * 3600,
           SUM(CASE WHEN ok = 1 THEN 1 ELSE 0 END),
           SUM(CASE WHEN ok = 1 THEN 0 ELSE 1 END),
           CAST(AVG(CASE WHEN ok = 1 THEN latency_ms END) AS INTEGER)
    FROM probe_results
    WHERE ts >= ${from} AND ts < ${currentHour}
    GROUP BY target_id, ts / 3600
  `);

  db.run(sql`DELETE FROM probe_results WHERE ts < ${now - 30 * DAY}`);
  db.run(sql`DELETE FROM aggregates_hourly WHERE hour_ts < ${now - 365 * DAY}`);
  db.run(sql`DELETE FROM gfw_checks WHERE ts < ${now - 180 * DAY}`);
  db.run(sql`DELETE FROM route_checks WHERE ts < ${now - 180 * DAY}`);
  db.run(sql`DELETE FROM ssl_checks WHERE ts < ${now - 365 * DAY}`);
  db.run(sql`DELETE FROM alerts_log WHERE ts < ${now - 90 * DAY}`);
}
