import type Database from "better-sqlite3";

interface Migration {
  version: number;
  name: string;
  up: (sqlite: Database.Database) => void;
}

/** 旧版写标签中断后可能只剩主标签字段。仅补齐仍存在的标签，不改变其他关联。 */
export const MISSING_PRIMARY_TAGS_SQL = `
  SELECT t.id AS target_id, t.tag_id
  FROM targets t JOIN tags g ON g.id = t.tag_id
  WHERE NOT EXISTS (
    SELECT 1 FROM target_tags tt WHERE tt.target_id = t.id AND tt.tag_id = t.tag_id
  )`;

const BASE_SCHEMA_SQL = `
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
    alerts_enabled INTEGER NOT NULL DEFAULT 1,
    alert_down_enabled INTEGER NOT NULL DEFAULT 1,
    alert_ssl_enabled INTEGER NOT NULL DEFAULT 1,
    alert_gfw_enabled INTEGER NOT NULL DEFAULT 1,
    quiet_start_min INTEGER,
    quiet_end_min INTEGER,
    maintenance_until INTEGER,
    alert_escalation_enabled INTEGER NOT NULL DEFAULT 1,
    alert_escalation_steps TEXT,
    public_enabled INTEGER NOT NULL DEFAULT 0,
    public_name TEXT NOT NULL DEFAULT '',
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
  -- 历史版本可能产生重复的未恢复事件：保留最早一条，其余立即置为已恢复。
  UPDATE incidents
  SET resolved_at = started_at
  WHERE resolved_at IS NULL
    AND id NOT IN (
      SELECT MIN(id) FROM incidents WHERE resolved_at IS NULL GROUP BY target_id, kind
    );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_incidents_open
    ON incidents (target_id, kind) WHERE resolved_at IS NULL;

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
    attempt INTEGER NOT NULL DEFAULT 1,
    next_retry_at INTEGER,
    ts INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_alerts_dedup_ts ON alerts_log (dedup_key, ts);
  CREATE INDEX IF NOT EXISTS idx_alerts_channel_dedup_ts
    ON alerts_log (channel, dedup_key, ts);

  CREATE TABLE IF NOT EXISTS service_heartbeats (
    service TEXT PRIMARY KEY,
    ts INTEGER NOT NULL,
    details TEXT
  );
`;

function columnNames(sqlite: Database.Database, table: string): Set<string> {
  return new Set(
    (sqlite.pragma(`table_info(${table})`) as Array<{ name: string }>).map(
      (column) => column.name,
    ),
  );
}

function addMissingColumns(
  sqlite: Database.Database,
  table: string,
  additions: Array<[string, string]>,
): void {
  const existing = columnNames(sqlite, table);
  for (const [name, definition] of additions) {
    if (!existing.has(name)) {
      sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
    }
  }
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "baseline_schema",
    up: (sqlite) => sqlite.exec(BASE_SCHEMA_SQL),
  },
  {
    version: 2,
    name: "http_and_ssl_details",
    up: (sqlite) => {
      // CREATE TABLE IF NOT EXISTS 不会给历史数据库补列，必须逐列兼容 V1 数据。
      addMissingColumns(sqlite, "targets", [
        ["http_scheme", "TEXT NOT NULL DEFAULT 'auto'"],
        ["http_path", "TEXT NOT NULL DEFAULT '/'"],
        ["http_method", "TEXT NOT NULL DEFAULT 'GET'"],
        ["http_host_header", "TEXT NOT NULL DEFAULT ''"],
        ["expected_status_min", "INTEGER NOT NULL DEFAULT 200"],
        ["expected_status_max", "INTEGER NOT NULL DEFAULT 399"],
        ["timeout_ms", "INTEGER NOT NULL DEFAULT 3000"],
        ["retries", "INTEGER NOT NULL DEFAULT 0"],
        ["recovery_threshold", "INTEGER NOT NULL DEFAULT 1"],
      ]);
      addMissingColumns(sqlite, "probe_results", [["error_kind", "TEXT"]]);

      const sslColumns = columnNames(sqlite, "ssl_checks");
      addMissingColumns(sqlite, "ssl_checks", [
        ["status", "TEXT NOT NULL DEFAULT 'unknown'"],
        ["hostname_valid", "INTEGER"],
        ["chain_trusted", "INTEGER"],
        ["self_signed", "INTEGER"],
        ["san_json", "TEXT"],
        ["fingerprint_256", "TEXT"],
        ["chain_json", "TEXT"],
        ["authorization_error", "TEXT"],
      ]);
      if (!sslColumns.has("retrieved")) {
        sqlite.exec("ALTER TABLE ssl_checks ADD COLUMN retrieved INTEGER NOT NULL DEFAULT 0");
        // 历史 valid 仅表示曾读取证书；不要把未经完整校验的数据标为有效。
        sqlite.exec("UPDATE ssl_checks SET retrieved = valid");
      }
    },
  },
  {
    version: 3,
    name: "managed_tags",
    up: (sqlite) => {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS tags (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL
        );
      `);
      const targetColumns = columnNames(sqlite, "targets");
      if (!targetColumns.has("tag_id")) {
        sqlite.exec(
          "ALTER TABLE targets ADD COLUMN tag_id INTEGER REFERENCES tags(id) ON DELETE SET NULL",
        );
      }
      sqlite.exec(`
        INSERT OR IGNORE INTO tags (name, created_at)
        SELECT TRIM(group_name), MIN(created_at)
        FROM targets
        WHERE TRIM(group_name) <> ''
        GROUP BY TRIM(group_name);

        UPDATE targets
        SET tag_id = (SELECT id FROM tags WHERE tags.name = TRIM(targets.group_name))
        WHERE tag_id IS NULL AND TRIM(group_name) <> '';

        CREATE INDEX IF NOT EXISTS idx_targets_tag ON targets (tag_id);
      `);
    },
  },
  {
    version: 4,
    name: "job_runtime_status",
    up: (sqlite) => {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS job_statuses (
          name TEXT PRIMARY KEY,
          last_started_at INTEGER,
          last_success_at INTEGER,
          last_failure_at INTEGER,
          last_duration_ms INTEGER,
          consecutive_failures INTEGER NOT NULL DEFAULT 0,
          last_error TEXT
        );
      `);
    },
  },
  {
    version: 5,
    name: "security_audit_log",
    up: (sqlite) => {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS security_audit_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts INTEGER NOT NULL,
          event_type TEXT NOT NULL,
          ok INTEGER NOT NULL,
          client_ip TEXT NOT NULL,
          user_agent TEXT,
          path TEXT,
          details TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_security_audit_ts
          ON security_audit_log (ts);
        CREATE INDEX IF NOT EXISTS idx_security_audit_event_ip_ts
          ON security_audit_log (event_type, client_ip, ts);
      `);
    },
  },
  {
    version: 6,
    name: "alert_delivery_retries",
    up: (sqlite) => {
      addMissingColumns(sqlite, "alerts_log", [
        ["attempt", "INTEGER NOT NULL DEFAULT 1"],
        ["next_retry_at", "INTEGER"],
      ]);
      sqlite.exec(`
        CREATE INDEX IF NOT EXISTS idx_alerts_channel_dedup_ts
          ON alerts_log (channel, dedup_key, ts);
      `);
    },
  },
  {
    version: 7,
    name: "target_alert_rules",
    up: (sqlite) => {
      addMissingColumns(sqlite, "targets", [
        ["alerts_enabled", "INTEGER NOT NULL DEFAULT 1"],
        ["alert_down_enabled", "INTEGER NOT NULL DEFAULT 1"],
        ["alert_ssl_enabled", "INTEGER NOT NULL DEFAULT 1"],
        ["alert_gfw_enabled", "INTEGER NOT NULL DEFAULT 1"],
        ["quiet_start_min", "INTEGER"],
        ["quiet_end_min", "INTEGER"],
        ["maintenance_until", "INTEGER"],
      ]);
    },
  },
  {
    version: 8,
    name: "target_alert_escalation",
    up: (sqlite) => {
      // 阶梯留空表示沿用全局默认，旧库补列后行为与全局配置一致。
      addMissingColumns(sqlite, "targets", [
        ["alert_escalation_enabled", "INTEGER NOT NULL DEFAULT 1"],
        ["alert_escalation_steps", "TEXT"],
      ]);
    },
  },
  {
    version: 9,
    name: "public_status_page",
    up: (sqlite) => {
      // 公开状态页对外可见，旧目标必须保持不公开，由管理员逐个显式打开。
      addMissingColumns(sqlite, "targets", [
        ["public_enabled", "INTEGER NOT NULL DEFAULT 0"],
        ["public_name", "TEXT NOT NULL DEFAULT ''"],
      ]);
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS announcements (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          title TEXT NOT NULL,
          body TEXT NOT NULL DEFAULT '',
          severity TEXT NOT NULL DEFAULT 'info',
          starts_at INTEGER NOT NULL,
          ends_at INTEGER,
          published INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_announcements_starts
          ON announcements (starts_at);
      `);
    },
  },
  {
    version: 10,
    name: "multi_probe_nodes",
    up: (sqlite) => {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS probe_nodes (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          region TEXT NOT NULL DEFAULT '',
          isp TEXT NOT NULL DEFAULT '',
          token_hash TEXT NOT NULL,
          is_builtin INTEGER NOT NULL DEFAULT 0,
          enabled INTEGER NOT NULL DEFAULT 1,
          last_seen_at INTEGER,
          registered_at INTEGER NOT NULL,
          ip_address TEXT NOT NULL DEFAULT '',
          version TEXT NOT NULL DEFAULT ''
        );
      `);
      addMissingColumns(sqlite, "probe_results", [
        ["node_id", "TEXT NOT NULL DEFAULT '__local__'"],
      ]);
      addMissingColumns(sqlite, "gfw_checks", [
        ["node_id", "TEXT NOT NULL DEFAULT '__local__'"],
      ]);
      sqlite.exec(`
        CREATE INDEX IF NOT EXISTS idx_probe_target_node_ts
          ON probe_results (target_id, node_id, ts);
        CREATE INDEX IF NOT EXISTS idx_gfw_target_node_ts
          ON gfw_checks (target_id, node_id, ts);
      `);
      const now = Math.floor(Date.now() / 1000);
      sqlite.exec(`
        INSERT OR IGNORE INTO probe_nodes (id, name, region, isp, token_hash, is_builtin, enabled, registered_at)
        VALUES ('__local__', '本机节点', '', '', '', 1, 1, ${now});
      `);
    },
  },
  {
    version: 11,
    name: "notification_outbox",
    up: (sqlite) => {
      // 对外通知事件流：告警进入渠道发送前先落一行，外部机器人按 id 游标增量拉取。
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS notification_outbox (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          dedup_key TEXT NOT NULL,
          ts INTEGER NOT NULL,
          kind TEXT NOT NULL,
          action TEXT NOT NULL,
          level INTEGER,
          severity TEXT NOT NULL,
          target_id INTEGER,
          incident_id INTEGER,
          title TEXT NOT NULL,
          body TEXT NOT NULL,
          payload TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_outbox_ts
          ON notification_outbox (ts);
        CREATE INDEX IF NOT EXISTS idx_outbox_dedup_ts
          ON notification_outbox (dedup_key, ts);
      `);
    },
  },
  {
    version: 12,
    name: "host_resource_metrics",
    up: (sqlite) => {
      // 被监控主机的资源时间序列：由内置 worker 自采集 __local__ 节点，
      // 远程节点通过 POST /api/agent/host-metrics 上报。ts 一律是服务端时间。
      // 列表、图表和将来的阈值告警要读的是标量列；只在详情页渲染的可变基数明细走 JSON 列。
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS host_metrics (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          node_id TEXT NOT NULL DEFAULT '__local__',
          ts INTEGER NOT NULL,
          platform TEXT NOT NULL DEFAULT '',
          interval_sec INTEGER,
          cpu_pct REAL,
          cpu_iowait_pct REAL,
          cpu_count INTEGER,
          load1 REAL,
          load5 REAL,
          load15 REAL,
          mem_total_bytes INTEGER,
          mem_available_bytes INTEGER,
          mem_used_pct REAL,
          swap_total_bytes INTEGER,
          swap_used_bytes INTEGER,
          disk_max_used_pct REAL,
          disks_json TEXT,
          net_rx_bytes_per_sec REAL,
          net_tx_bytes_per_sec REAL,
          net_json TEXT,
          procs_total INTEGER,
          procs_running INTEGER,
          top_procs_json TEXT,
          uptime_sec INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_host_metrics_node_ts
          ON host_metrics (node_id, ts);
      `);
    },
  },
  {
    version: 13,
    name: "host_metric_alerts",
    up: (sqlite) => {
      // 主机指标阈值告警状态表。与 incidents（target-scoped）互不干扰，本表是 node-scoped。
      // 每条记录跟踪一个节点上一种指标的一次持续超限事件。
      // 唯一部分索引防止同一节点同一指标同时存在两个未恢复告警。
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS host_alerts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          node_id TEXT NOT NULL,
          metric_kind TEXT NOT NULL,
          threshold REAL NOT NULL,
          current_value REAL NOT NULL,
          consecutive_count INTEGER NOT NULL DEFAULT 1,
          started_at INTEGER NOT NULL,
          resolved_at INTEGER,
          summary TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_host_alerts_node_kind
          ON host_alerts (node_id, metric_kind);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_host_alerts_open
          ON host_alerts (node_id, metric_kind) WHERE resolved_at IS NULL;
      `);
    },
  },
  {
    version: 14,
    name: "status_subscribers",
    up: (sqlite) => {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS status_subscribers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          type TEXT NOT NULL,
          endpoint TEXT NOT NULL,
          webhook_secret TEXT,
          verify_token TEXT NOT NULL,
          unsubscribe_token TEXT NOT NULL,
          confirmed INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          confirmed_at INTEGER
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_status_subscribers_endpoint
          ON status_subscribers (type, endpoint);
      `);
    },
  },
  {
    version: 15,
    name: "target_tags_junction",
    up: (sqlite) => {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS target_tags (
          target_id INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
          tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
          PRIMARY KEY (target_id, tag_id)
        );
        CREATE INDEX IF NOT EXISTS idx_target_tags_tag ON target_tags (tag_id);

        INSERT INTO target_tags (target_id, tag_id) ${MISSING_PRIMARY_TAGS_SQL};
      `);
    },
  },
  {
    version: 16,
    name: "probe_retry_count",
    up(sqlite) {
      addMissingColumns(sqlite, "probe_results", [["retry_count", "INTEGER NOT NULL DEFAULT 0"]]);
    },
  },
  {
    version: 17,
    name: "show_page_and_delivery_titles",
    up(sqlite) {
      addMissingColumns(sqlite, "alerts_log", [["title", "TEXT"]]);
      sqlite.exec(`CREATE TABLE IF NOT EXISTS show_settings (id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT FALSE);
        CREATE TABLE IF NOT EXISTS show_targets (target_id INTEGER PRIMARY KEY REFERENCES targets(id) ON DELETE CASCADE, alias TEXT NOT NULL);`);
    },
  },
  {
    version: 18,
    name: "show_page_display_settings",
    up(sqlite) {
      addMissingColumns(sqlite, "show_settings", [
        ["show_addresses", "INTEGER NOT NULL DEFAULT 0"],
        ["show_latency", "INTEGER NOT NULL DEFAULT 1"],
        ["groups_json", "TEXT NOT NULL DEFAULT '[]'"],
      ]);
      addMissingColumns(sqlite, "show_targets", [
        ["published", "INTEGER NOT NULL DEFAULT 1"],
        ["show_address", "INTEGER NOT NULL DEFAULT 0"],
        ["group_id", "TEXT"],
      ]);
    },
  },
  {
    version: 19,
    name: "target_check_revisions",
    up(sqlite) {
      // 存量目标和样本同属版本 0，无需回填历史表。
      addMissingColumns(sqlite, "targets", [
        ["settings_revision", "INTEGER NOT NULL DEFAULT 0"],
        ["probe_revision", "INTEGER NOT NULL DEFAULT 0"],
        ["ssl_revision", "INTEGER NOT NULL DEFAULT 0"],
        ["gfw_revision", "INTEGER NOT NULL DEFAULT 0"],
      ]);
      for (const table of ["probe_results", "ssl_checks", "gfw_checks"]) {
        addMissingColumns(sqlite, table, [["revision", "INTEGER NOT NULL DEFAULT 0"]]);
      }
    },
  },
  {
    version: 20,
    name: "primary_tag_links_and_ssl_dates",
    up(sqlite) {
      // SQLite 的 INTEGER 已能保存 2038 年后的证书时间。
      sqlite.exec(`INSERT INTO target_tags (target_id, tag_id) ${MISSING_PRIMARY_TAGS_SQL}`);
    },
  },
];

export const CURRENT_SCHEMA_VERSION = MIGRATIONS.at(-1)?.version ?? 0;

export interface MigrationRecord {
  version: number;
  name: string;
  appliedAt: number;
}

export function getMigrationRecords(sqlite: Database.Database): MigrationRecord[] {
  const exists = sqlite
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get();
  if (!exists) return [];
  return sqlite
    .prepare("SELECT version, name, applied_at AS appliedAt FROM schema_migrations ORDER BY version")
    .all() as MigrationRecord[];
}

/**
 * 顺序、事务化执行数据库迁移。BEGIN IMMEDIATE 会序列化 Web、worker 和 Next 构建
 * 期间的并发初始化；每个迁移本身仍保持幂等，兼容没有版本表的 V1 数据库。
 */
export function runMigrations(sqlite: Database.Database): void {
  sqlite.exec("BEGIN IMMEDIATE");
  try {
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      );
    `);
    const records = getMigrationRecords(sqlite);
    const applied = new Set(records.map((record) => record.version));
    const newest = records.at(-1)?.version ?? 0;
    if (newest > CURRENT_SCHEMA_VERSION) {
      throw new Error(
        `数据库结构版本 ${newest} 高于应用支持的 ${CURRENT_SCHEMA_VERSION}，拒绝降级启动`,
      );
    }

    const insert = sqlite.prepare(
      "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
    );
    for (const migration of MIGRATIONS) {
      if (applied.has(migration.version)) continue;
      migration.up(sqlite);
      insert.run(migration.version, migration.name, Math.floor(Date.now() / 1000));
    }
    sqlite.exec("COMMIT");
  } catch (error) {
    if (sqlite.inTransaction) sqlite.exec("ROLLBACK");
    throw error;
  }
}
