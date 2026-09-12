import type Database from "better-sqlite3";

/**
 * 幂等建表。表结构以这里的 SQL 为准，Drizzle 定义与其保持一一对应，
 * 避免部署环境额外依赖 drizzle-kit。
 */
export function runMigrations(sqlite: Database.Database): void {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS targets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      host TEXT NOT NULL,
      port INTEGER NOT NULL DEFAULT 443,
      kind TEXT NOT NULL DEFAULT 'domain',
      group_name TEXT NOT NULL DEFAULT '',
      check_method TEXT NOT NULL DEFAULT 'tcp',
      enabled INTEGER NOT NULL DEFAULT 1,
      ssl_monitor INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS probe_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      target_id INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
      ts INTEGER NOT NULL,
      method TEXT NOT NULL,
      ok INTEGER NOT NULL,
      latency_ms INTEGER,
      error TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_probe_target_ts ON probe_results (target_id, ts);

    CREATE TABLE IF NOT EXISTS ssl_checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      target_id INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
      ts INTEGER NOT NULL,
      issuer TEXT,
      subject TEXT,
      not_before INTEGER,
      not_after INTEGER,
      days_left INTEGER,
      valid INTEGER NOT NULL,
      error TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_ssl_target_ts ON ssl_checks (target_id, ts);

    CREATE TABLE IF NOT EXISTS incidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      target_id INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      summary TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      resolved_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_incidents_target_started ON incidents (target_id, started_at);

    CREATE TABLE IF NOT EXISTS gfw_checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      target_id INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
      ts INTEGER NOT NULL,
      verdict TEXT NOT NULL,
      evidence TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_gfw_target_ts ON gfw_checks (target_id, ts);

    CREATE TABLE IF NOT EXISTS route_checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      target_id INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
      ts INTEGER NOT NULL,
      isp TEXT NOT NULL,
      node TEXT NOT NULL DEFAULT '',
      method TEXT NOT NULL DEFAULT 'ping',
      ok INTEGER NOT NULL,
      avg_latency_ms INTEGER,
      result_json TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_route_target_ts ON route_checks (target_id, ts);

    CREATE TABLE IF NOT EXISTS alerts_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dedup_key TEXT NOT NULL,
      channel TEXT NOT NULL,
      ok INTEGER NOT NULL,
      error TEXT,
      ts INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_alerts_dedup_ts ON alerts_log (dedup_key, ts);

    CREATE TABLE IF NOT EXISTS aggregates_hourly (
      target_id INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
      hour_ts INTEGER NOT NULL,
      ok_count INTEGER NOT NULL,
      fail_count INTEGER NOT NULL,
      avg_latency_ms INTEGER,
      PRIMARY KEY (target_id, hour_ts)
    );
  `);
}
