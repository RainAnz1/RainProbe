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
      http_scheme TEXT NOT NULL DEFAULT 'auto',
      http_path TEXT NOT NULL DEFAULT '/',
      http_method TEXT NOT NULL DEFAULT 'GET',
      http_host_header TEXT NOT NULL DEFAULT '',
      expected_status_min INTEGER NOT NULL DEFAULT 200,
      expected_status_max INTEGER NOT NULL DEFAULT 399,
      timeout_ms INTEGER NOT NULL DEFAULT 3000,
      retries INTEGER NOT NULL DEFAULT 0,
      recovery_threshold INTEGER NOT NULL DEFAULT 1,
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
      error TEXT,
      error_kind TEXT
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
      retrieved INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'unknown',
      hostname_valid INTEGER,
      chain_trusted INTEGER,
      self_signed INTEGER,
      san_json TEXT,
      fingerprint_256 TEXT,
      chain_json TEXT,
      authorization_error TEXT,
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
    -- 历史版本可能在并发下产生重复的未恢复事件：建偏唯一索引前先合并（保留最早一条，其余立即置为已恢复）
    UPDATE incidents
    SET resolved_at = started_at
    WHERE resolved_at IS NULL
      AND id NOT IN (
        SELECT MIN(id) FROM incidents WHERE resolved_at IS NULL GROUP BY target_id, kind
      );
    -- 同一目标同一类型只允许存在一个未恢复事件（防并发重复开启）
    CREATE UNIQUE INDEX IF NOT EXISTS idx_incidents_open ON incidents (target_id, kind) WHERE resolved_at IS NULL;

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

    CREATE TABLE IF NOT EXISTS service_heartbeats (
      service TEXT PRIMARY KEY,
      ts INTEGER NOT NULL,
      details TEXT
    );
  `);

  // CREATE TABLE IF NOT EXISTS 不会给历史数据库补列；逐列检测以兼容已有 V1 数据。
  const targetColumns = new Set(
    (sqlite.pragma("table_info(targets)") as Array<{ name: string }>).map((column) => column.name),
  );
  const additions: Array<[string, string]> = [
    ["http_scheme", "TEXT NOT NULL DEFAULT 'auto'"],
    ["http_path", "TEXT NOT NULL DEFAULT '/'"],
    ["http_method", "TEXT NOT NULL DEFAULT 'GET'"],
    ["http_host_header", "TEXT NOT NULL DEFAULT ''"],
    ["expected_status_min", "INTEGER NOT NULL DEFAULT 200"],
    ["expected_status_max", "INTEGER NOT NULL DEFAULT 399"],
    ["timeout_ms", "INTEGER NOT NULL DEFAULT 3000"],
    ["retries", "INTEGER NOT NULL DEFAULT 0"],
    ["recovery_threshold", "INTEGER NOT NULL DEFAULT 1"],
  ];
  for (const [name, definition] of additions) {
    if (!targetColumns.has(name)) {
      sqlite.exec(`ALTER TABLE targets ADD COLUMN ${name} ${definition}`);
    }
  }

  const probeColumns = new Set(
    (sqlite.pragma("table_info(probe_results)") as Array<{ name: string }>).map(
      (column) => column.name,
    ),
  );
  if (!probeColumns.has("error_kind")) {
    sqlite.exec("ALTER TABLE probe_results ADD COLUMN error_kind TEXT");
  }

  const sslColumns = new Set(
    (sqlite.pragma("table_info(ssl_checks)") as Array<{ name: string }>).map(
      (column) => column.name,
    ),
  );
  const sslAdditions: Array<[string, string]> = [
    ["status", "TEXT NOT NULL DEFAULT 'unknown'"],
    ["hostname_valid", "INTEGER"],
    ["chain_trusted", "INTEGER"],
    ["self_signed", "INTEGER"],
    ["san_json", "TEXT"],
    ["fingerprint_256", "TEXT"],
    ["chain_json", "TEXT"],
    ["authorization_error", "TEXT"],
  ];
  for (const [name, definition] of sslAdditions) {
    if (!sslColumns.has(name)) {
      sqlite.exec(`ALTER TABLE ssl_checks ADD COLUMN ${name} ${definition}`);
    }
  }
  if (!sslColumns.has("retrieved")) {
    sqlite.exec("ALTER TABLE ssl_checks ADD COLUMN retrieved INTEGER NOT NULL DEFAULT 0");
    // 历史版本的 valid 表示成功读取证书；只在首次补列时映射，避免覆盖新语义的数据。
    sqlite.exec("UPDATE ssl_checks SET retrieved = valid");
  }
}
