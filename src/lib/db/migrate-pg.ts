/**
 * PostgreSQL 迁移系统。
 *
 * 使用 postgres.js 异步执行。版本 15 为 PostgreSQL 基线，
 * 后续增量迁移与 SQLite 的 migrate.ts 保持版本一致。
 *
 * 用法：在 db/index.ts 初始化 PG 时调用 `await runPgMigrations(pgClient)`。
 */
import { MISSING_PRIMARY_TAGS_SQL } from "./migrate";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PgClient = any;

interface PgMigration {
  version: number;
  name: string;
  up: (sql: PgClient) => Promise<void>;
}

// ---------------------------------------------------------------------------
// DDL — 版本 15 基线
// ---------------------------------------------------------------------------

const BASELINE_DDL = `
  -- 可复用的目标标签
  CREATE TABLE IF NOT EXISTS tags (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
  );

  -- 监控目标
  CREATE TABLE IF NOT EXISTS targets (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    host TEXT NOT NULL,
    port INTEGER NOT NULL DEFAULT 443,
    kind TEXT NOT NULL DEFAULT 'domain',
    group_name TEXT NOT NULL DEFAULT '',
    tag_id INTEGER REFERENCES tags(id) ON DELETE SET NULL,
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
    alerts_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    alert_down_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    alert_ssl_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    alert_gfw_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    quiet_start_min INTEGER,
    quiet_end_min INTEGER,
    maintenance_until INTEGER,
    alert_escalation_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    alert_escalation_steps TEXT,
    public_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    public_name TEXT NOT NULL DEFAULT '',
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    ssl_monitor BOOLEAN NOT NULL DEFAULT TRUE,
    created_at INTEGER NOT NULL
  );

  -- 目标与标签的多对多关联
  CREATE TABLE IF NOT EXISTS target_tags (
    target_id INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
    tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (target_id, tag_id)
  );
  CREATE INDEX IF NOT EXISTS idx_target_tags_tag ON target_tags (tag_id);
  CREATE INDEX IF NOT EXISTS idx_targets_tag ON targets (tag_id);

  -- 探测结果
  CREATE TABLE IF NOT EXISTS probe_results (
    id SERIAL PRIMARY KEY,
    target_id INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
    ts INTEGER NOT NULL,
    method TEXT NOT NULL,
    ok BOOLEAN NOT NULL,
    latency_ms INTEGER,
    error TEXT,
    error_kind TEXT,
    node_id TEXT NOT NULL DEFAULT '__local__'
  );
  CREATE INDEX IF NOT EXISTS idx_probe_target_ts ON probe_results (target_id, ts);
  CREATE INDEX IF NOT EXISTS idx_probe_target_node_ts ON probe_results (target_id, node_id, ts);

  -- SSL 证书检查
  CREATE TABLE IF NOT EXISTS ssl_checks (
    id SERIAL PRIMARY KEY,
    target_id INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
    ts INTEGER NOT NULL,
    issuer TEXT,
    subject TEXT,
    not_before INTEGER,
    not_after INTEGER,
    days_left INTEGER,
    retrieved BOOLEAN NOT NULL DEFAULT FALSE,
    status TEXT NOT NULL DEFAULT 'unknown',
    hostname_valid BOOLEAN,
    chain_trusted BOOLEAN,
    self_signed BOOLEAN,
    san_json TEXT,
    fingerprint_256 TEXT,
    chain_json TEXT,
    authorization_error TEXT,
    valid BOOLEAN NOT NULL,
    error TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_ssl_target_ts ON ssl_checks (target_id, ts);

  -- 事件
  CREATE TABLE IF NOT EXISTS incidents (
    id SERIAL PRIMARY KEY,
    target_id INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    summary TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    resolved_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_incidents_target_started ON incidents (target_id, started_at);

  -- GFW 检测
  CREATE TABLE IF NOT EXISTS gfw_checks (
    id SERIAL PRIMARY KEY,
    target_id INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
    ts INTEGER NOT NULL,
    verdict TEXT NOT NULL,
    evidence TEXT,
    node_id TEXT NOT NULL DEFAULT '__local__'
  );
  CREATE INDEX IF NOT EXISTS idx_gfw_target_ts ON gfw_checks (target_id, ts);
  CREATE INDEX IF NOT EXISTS idx_gfw_target_node_ts ON gfw_checks (target_id, node_id, ts);

  -- 三网延迟
  CREATE TABLE IF NOT EXISTS route_checks (
    id SERIAL PRIMARY KEY,
    target_id INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
    ts INTEGER NOT NULL,
    isp TEXT NOT NULL,
    node TEXT NOT NULL DEFAULT '',
    method TEXT NOT NULL DEFAULT 'ping',
    ok BOOLEAN NOT NULL,
    avg_latency_ms INTEGER,
    result_json TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_route_target_ts ON route_checks (target_id, ts);

  -- 告警日志
  CREATE TABLE IF NOT EXISTS alerts_log (
    id SERIAL PRIMARY KEY,
    dedup_key TEXT NOT NULL,
    channel TEXT NOT NULL,
    ok BOOLEAN NOT NULL,
    error TEXT,
    attempt INTEGER NOT NULL DEFAULT 1,
    next_retry_at INTEGER,
    ts INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_alerts_dedup_ts ON alerts_log (dedup_key, ts);
  CREATE INDEX IF NOT EXISTS idx_alerts_channel_dedup_ts ON alerts_log (channel, dedup_key, ts);

  -- 通知事件流
  CREATE TABLE IF NOT EXISTS notification_outbox (
    id SERIAL PRIMARY KEY,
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
  CREATE INDEX IF NOT EXISTS idx_outbox_ts ON notification_outbox (ts);
  CREATE INDEX IF NOT EXISTS idx_outbox_dedup_ts ON notification_outbox (dedup_key, ts);

  -- 服务心跳
  CREATE TABLE IF NOT EXISTS service_heartbeats (
    service TEXT PRIMARY KEY,
    ts INTEGER NOT NULL,
    details TEXT
  );

  -- 任务状态
  CREATE TABLE IF NOT EXISTS job_statuses (
    name TEXT PRIMARY KEY,
    last_started_at INTEGER,
    last_success_at INTEGER,
    last_failure_at INTEGER,
    last_duration_ms INTEGER,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    last_error TEXT
  );

  -- 公告
  CREATE TABLE IF NOT EXISTS announcements (
    id SERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    severity TEXT NOT NULL DEFAULT 'info',
    starts_at INTEGER NOT NULL,
    ends_at INTEGER,
    published BOOLEAN NOT NULL DEFAULT TRUE,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_announcements_starts ON announcements (starts_at);

  -- 探测节点
  CREATE TABLE IF NOT EXISTS probe_nodes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    region TEXT NOT NULL DEFAULT '',
    isp TEXT NOT NULL DEFAULT '',
    token_hash TEXT NOT NULL,
    is_builtin BOOLEAN NOT NULL DEFAULT FALSE,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    last_seen_at INTEGER,
    registered_at INTEGER NOT NULL,
    ip_address TEXT NOT NULL DEFAULT '',
    version TEXT NOT NULL DEFAULT ''
  );

  -- 主机指标
  CREATE TABLE IF NOT EXISTS host_metrics (
    id SERIAL PRIMARY KEY,
    node_id TEXT NOT NULL DEFAULT '__local__',
    ts INTEGER NOT NULL,
    platform TEXT NOT NULL DEFAULT '',
    interval_sec INTEGER,
    cpu_pct DOUBLE PRECISION,
    cpu_iowait_pct DOUBLE PRECISION,
    cpu_count INTEGER,
    load1 DOUBLE PRECISION,
    load5 DOUBLE PRECISION,
    load15 DOUBLE PRECISION,
    mem_total_bytes BIGINT,
    mem_available_bytes BIGINT,
    mem_used_pct DOUBLE PRECISION,
    swap_total_bytes BIGINT,
    swap_used_bytes BIGINT,
    disk_max_used_pct DOUBLE PRECISION,
    disks_json TEXT,
    net_rx_bytes_per_sec DOUBLE PRECISION,
    net_tx_bytes_per_sec DOUBLE PRECISION,
    net_json TEXT,
    procs_total INTEGER,
    procs_running INTEGER,
    top_procs_json TEXT,
    uptime_sec INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_host_metrics_node_ts ON host_metrics (node_id, ts);

  -- 主机告警
  CREATE TABLE IF NOT EXISTS host_alerts (
    id SERIAL PRIMARY KEY,
    node_id TEXT NOT NULL,
    metric_kind TEXT NOT NULL,
    threshold DOUBLE PRECISION NOT NULL,
    current_value DOUBLE PRECISION NOT NULL,
    consecutive_count INTEGER NOT NULL DEFAULT 1,
    started_at INTEGER NOT NULL,
    resolved_at INTEGER,
    summary TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_host_alerts_node_kind ON host_alerts (node_id, metric_kind);

  -- 状态页订阅
  CREATE TABLE IF NOT EXISTS status_subscribers (
    id SERIAL PRIMARY KEY,
    type TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    webhook_secret TEXT,
    verify_token TEXT NOT NULL,
    unsubscribe_token TEXT NOT NULL,
    confirmed BOOLEAN NOT NULL DEFAULT FALSE,
    created_at INTEGER NOT NULL,
    confirmed_at INTEGER
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_status_subscribers_endpoint
    ON status_subscribers (type, endpoint);

  -- 安全审计
  CREATE TABLE IF NOT EXISTS security_audit_log (
    id SERIAL PRIMARY KEY,
    ts INTEGER NOT NULL,
    event_type TEXT NOT NULL,
    ok BOOLEAN NOT NULL,
    client_ip TEXT NOT NULL,
    user_agent TEXT,
    path TEXT,
    details TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_security_audit_ts ON security_audit_log (ts);
  CREATE INDEX IF NOT EXISTS idx_security_audit_event_ip_ts
    ON security_audit_log (event_type, client_ip, ts);
`;

// PG 支持 unique partial index，用于防止同一目标/节点同时存在多个未恢复事件
const PARTIAL_INDEXES_DDL = `
  CREATE UNIQUE INDEX IF NOT EXISTS idx_incidents_open
    ON incidents (target_id, kind) WHERE resolved_at IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_host_alerts_open
    ON host_alerts (node_id, metric_kind) WHERE resolved_at IS NULL;
`;

const SEED_LOCAL_NODE = `
  INSERT INTO probe_nodes (id, name, region, isp, token_hash, is_builtin, enabled, registered_at)
  VALUES ('__local__', '本机节点', '', '', '', TRUE, TRUE, $1)
  ON CONFLICT (id) DO NOTHING;
`;

// ---------------------------------------------------------------------------
// 迁移列表
// ---------------------------------------------------------------------------

const MIGRATIONS: PgMigration[] = [
  {
    version: 15,
    name: "pg_baseline_schema",
    up: async (sql) => {
      await sql.unsafe(BASELINE_DDL);
      await sql.unsafe(PARTIAL_INDEXES_DDL);
      await sql.unsafe(SEED_LOCAL_NODE, [Math.floor(Date.now() / 1000)]);
    },
  },
  {
    version: 16,
    name: "probe_retry_count",
    up: async (sql) => {
      await sql.unsafe("ALTER TABLE probe_results ADD COLUMN IF NOT EXISTS retry_count INTEGER NOT NULL DEFAULT 0");
    },
  },
  {
    version: 17,
    name: "show_page_and_delivery_titles",
    up: async (sql) => {
      await sql.unsafe("ALTER TABLE alerts_log ADD COLUMN IF NOT EXISTS title TEXT");
      await sql.unsafe(`CREATE TABLE IF NOT EXISTS show_settings (id INTEGER PRIMARY KEY, enabled BOOLEAN NOT NULL DEFAULT FALSE);
        CREATE TABLE IF NOT EXISTS show_targets (target_id INTEGER PRIMARY KEY REFERENCES targets(id) ON DELETE CASCADE, alias TEXT NOT NULL);`);
    },
  },
  {
    version: 18,
    name: "show_page_display_settings",
    up: async (sql) => {
      await sql.unsafe(`ALTER TABLE show_settings
          ADD COLUMN IF NOT EXISTS show_addresses BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS show_latency BOOLEAN NOT NULL DEFAULT TRUE,
          ADD COLUMN IF NOT EXISTS groups_json TEXT NOT NULL DEFAULT '[]';
        ALTER TABLE show_targets
          ADD COLUMN IF NOT EXISTS published BOOLEAN NOT NULL DEFAULT TRUE,
          ADD COLUMN IF NOT EXISTS show_address BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS group_id TEXT;`);
    },
  },
  {
    version: 19,
    name: "target_check_revisions",
    up: async (sql) => {
      // 维护截止时间允许设置到 2100 年，Unix 秒可能超出 PostgreSQL INTEGER 的范围。
      await sql.unsafe(`ALTER TABLE targets
          ALTER COLUMN maintenance_until TYPE BIGINT,
          ADD COLUMN IF NOT EXISTS settings_revision INTEGER NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS probe_revision INTEGER NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS ssl_revision INTEGER NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS gfw_revision INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE probe_results ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE ssl_checks ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE gfw_checks ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 0;`);
    },
  },
  {
    version: 20,
    name: "primary_tag_links_and_ssl_dates",
    up: async (sql) => {
      // 长期证书的有效期可能超出 32 位 Unix 秒的范围。
      await sql.unsafe(`ALTER TABLE ssl_checks
          ALTER COLUMN not_before TYPE BIGINT,
          ALTER COLUMN not_after TYPE BIGINT;`);
      await sql.unsafe(`INSERT INTO target_tags (target_id, tag_id)
        ${MISSING_PRIMARY_TAGS_SQL} ON CONFLICT DO NOTHING`);
    },
  },
];

export const PG_CURRENT_SCHEMA_VERSION = MIGRATIONS.at(-1)?.version ?? 0;

// ---------------------------------------------------------------------------
// 迁移执行器
// ---------------------------------------------------------------------------

/**
 * 对 PG 数据库执行全部未应用的迁移。
 *
 * 使用 advisory lock + 事务确保多实例部署时只有一个实例执行迁移。
 * advisory lock ID = 0x5353_4C00 ("SSL\0") 避免与其他应用冲突。
 * 所有 DDL 在同一事务中执行（PostgreSQL 的 DDL 天然支持事务回滚）。
 */
export async function runPgMigrations(sql: PgClient): Promise<void> {
  const LOCK_ID = 0x5353_4C00;

  // 首次创建版本表也要串行，避免多个实例同时在空库中建表。
  await sql.begin(async (tx: PgClient) => {
    await tx.unsafe(`SELECT pg_advisory_xact_lock(${LOCK_ID})`);
    await tx.unsafe(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      );
    `);

    const records = await tx.unsafe(
      "SELECT version FROM schema_migrations ORDER BY version",
    );
    const applied = new Set(records.map((r: { version: number }) => r.version));
    const newest = records.length > 0 ? Math.max(...records.map((r: { version: number }) => r.version)) : 0;

    if (newest > PG_CURRENT_SCHEMA_VERSION) {
      throw new Error(
        `PostgreSQL 数据库结构版本 ${newest} 高于应用支持的 ${PG_CURRENT_SCHEMA_VERSION}，拒绝降级启动`,
      );
    }

    for (const migration of MIGRATIONS) {
      if (applied.has(migration.version)) continue;
      console.log(`[pg-migrate] 执行迁移 v${migration.version}: ${migration.name}`);
      await migration.up(tx);
      await tx.unsafe(
        "INSERT INTO schema_migrations (version, name, applied_at) VALUES ($1, $2, $3)",
        [migration.version, migration.name, Math.floor(Date.now() / 1000)],
      );
    }
  });
}
