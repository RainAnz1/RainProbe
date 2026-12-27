import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import {
  CURRENT_SCHEMA_VERSION,
  getMigrationRecords,
  runMigrations,
} from "@/lib/db/migrate";

test("历史数据库升级会补齐 HTTP 配置列并保留目标", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "server-ssl-migrate-"));
  const sqlite = new Database(path.join(dir, "old.db"));
  try {
    sqlite.exec(`
      CREATE TABLE targets (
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
      CREATE TABLE probe_results (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        target_id INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
        ts INTEGER NOT NULL,
        method TEXT NOT NULL,
        ok INTEGER NOT NULL,
        latency_ms INTEGER,
        error TEXT
      );
      CREATE TABLE ssl_checks (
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
      INSERT INTO targets (name, host, group_name, created_at) VALUES ('legacy', 'example.com', '生产', 1);
      INSERT INTO ssl_checks (target_id, ts, valid) VALUES (1, 1, 1);
    `);

    runMigrations(sqlite);
    runMigrations(sqlite);

    const migrations = getMigrationRecords(sqlite);
    assert.deepEqual(
      migrations.map((migration) => migration.version),
      Array.from({ length: CURRENT_SCHEMA_VERSION }, (_, index) => index + 1),
    );
    assert.equal(migrations.at(-1)?.version, CURRENT_SCHEMA_VERSION);

    const columns = sqlite.pragma("table_info(targets)") as Array<{ name: string }>;
    const names = new Set(columns.map((column) => column.name));
    for (const name of [
      "http_scheme",
      "http_path",
      "http_method",
      "http_host_header",
      "expected_status_min",
      "expected_status_max",
      "timeout_ms",
      "retries",
      "recovery_threshold",
    ]) {
      assert.ok(names.has(name), `缺少迁移列 ${name}`);
    }

    const row = sqlite.prepare("SELECT * FROM targets WHERE name = 'legacy'").get() as Record<
      string,
      unknown
    >;
    assert.equal(row.http_scheme, "auto");
    assert.equal(row.http_path, "/");
    assert.equal(row.http_method, "GET");
    assert.equal(row.expected_status_min, 200);
    assert.equal(row.expected_status_max, 399);
    assert.equal(row.timeout_ms, 3000);
    assert.equal(row.retries, 0);
    assert.equal(row.recovery_threshold, 1);
    assert.equal(typeof row.tag_id, "number");

    const migratedTag = sqlite.prepare("SELECT name FROM tags WHERE id = ?").get(row.tag_id) as {
      name: string;
    };
    assert.equal(migratedTag.name, "生产");

    const probeColumns = sqlite.pragma("table_info(probe_results)") as Array<{ name: string }>;
    assert.ok(probeColumns.some((column) => column.name === "error_kind"));

    const sslColumns = sqlite.pragma("table_info(ssl_checks)") as Array<{ name: string }>;
    for (const name of [
      "retrieved",
      "status",
      "hostname_valid",
      "chain_trusted",
      "self_signed",
      "san_json",
      "fingerprint_256",
      "chain_json",
      "authorization_error",
    ]) {
      assert.ok(sslColumns.some((column) => column.name === name), `缺少迁移列 ${name}`);
    }
    const oldSsl = sqlite.prepare("SELECT * FROM ssl_checks WHERE id = 1").get() as Record<
      string,
      unknown
    >;
    assert.equal(oldSsl.retrieved, 1);
    assert.equal(oldSsl.status, "unknown");
    assert.ok(
      (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'job_statuses'").get()),
      "缺少任务状态表",
    );
    assert.ok(
      sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'security_audit_log'").get(),
      "缺少安全审计表",
    );
    const alertColumns = sqlite.pragma("table_info(alerts_log)") as Array<{ name: string }>;
    assert.ok(alertColumns.some((column) => column.name === "attempt"), "告警日志缺少尝试次数字段");
    assert.ok(alertColumns.some((column) => column.name === "next_retry_at"), "告警日志缺少重试时间字段");
    const targetAlertColumns = new Set(
      (sqlite.pragma("table_info(targets)") as Array<{ name: string }>).map((column) => column.name),
    );
    for (const name of [
      "alerts_enabled",
      "alert_down_enabled",
      "alert_ssl_enabled",
      "alert_gfw_enabled",
      "quiet_start_min",
      "quiet_end_min",
      "maintenance_until",
      "alert_escalation_enabled",
      "alert_escalation_steps",
    ]) {
      assert.ok(targetAlertColumns.has(name), `目标告警规则缺少迁移列 ${name}`);
    }

    for (const name of ["public_enabled", "public_name"]) {
      assert.ok(targetAlertColumns.has(name), `公开状态页缺少迁移列 ${name}`);
    }
    // 状态页对外公开，旧目标必须保持不公开，由管理员逐个显式打开。
    const migratedPublic = sqlite
      .prepare("SELECT public_enabled, public_name FROM targets WHERE name = 'legacy'")
      .get() as { public_enabled: number; public_name: string };
    assert.equal(migratedPublic.public_enabled, 0);
    assert.equal(migratedPublic.public_name, "");

    assert.ok(
      sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'announcements'")
        .get(),
      "缺少公告表",
    );

    // v10: 多探测节点
    assert.ok(
      sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'probe_nodes'")
        .get(),
      "缺少探测节点表",
    );
    const probeNodeColumns = new Set(
      (sqlite.pragma("table_info(probe_nodes)") as Array<{ name: string }>).map((c) => c.name),
    );
    for (const name of ["id", "name", "region", "isp", "token_hash", "is_builtin", "enabled", "last_seen_at", "registered_at"]) {
      assert.ok(probeNodeColumns.has(name), `探测节点表缺少列 ${name}`);
    }
    const builtinNode = sqlite.prepare("SELECT * FROM probe_nodes WHERE id = '__local__'").get() as Record<string, unknown>;
    assert.ok(builtinNode, "缺少内置探测节点");
    assert.equal(builtinNode.is_builtin, 1);
    assert.equal(builtinNode.name, "本机节点");
    assert.ok(probeColumns.some((c) => c.name === "node_id"), "probe_results 缺少 node_id 列");
    const gfwColumns = sqlite.pragma("table_info(gfw_checks)") as Array<{ name: string }>;
    assert.ok(gfwColumns.some((c) => c.name === "node_id"), "gfw_checks 缺少 node_id 列");
    const legacyProbe = sqlite.prepare("SELECT node_id FROM probe_results LIMIT 0").columns();
    assert.ok(legacyProbe.length > 0, "probe_results node_id 列查询失败");

    // v11: 对外通知事件流
    assert.ok(
      sqlite
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'notification_outbox'",
        )
        .get(),
      "缺少通知事件流表",
    );
    const outboxColumns = new Set(
      (sqlite.pragma("table_info(notification_outbox)") as Array<{ name: string }>).map(
        (c) => c.name,
      ),
    );
    for (const name of [
      "id",
      "dedup_key",
      "ts",
      "kind",
      "action",
      "level",
      "severity",
      "target_id",
      "incident_id",
      "title",
      "body",
      "payload",
    ]) {
      assert.ok(outboxColumns.has(name), `通知事件流表缺少列 ${name}`);
    }

    // v12: 主机资源指标
    assert.ok(
      sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'host_metrics'")
        .get(),
      "缺少主机指标表",
    );
    const hostColumns = new Set(
      (sqlite.pragma("table_info(host_metrics)") as Array<{ name: string }>).map((c) => c.name),
    );
    for (const name of [
      "id",
      "node_id",
      "ts",
      "platform",
      "interval_sec",
      "cpu_pct",
      "cpu_iowait_pct",
      "cpu_count",
      "load1",
      "load5",
      "load15",
      "mem_total_bytes",
      "mem_available_bytes",
      "mem_used_pct",
      "swap_total_bytes",
      "swap_used_bytes",
      "disk_max_used_pct",
      "disks_json",
      "net_rx_bytes_per_sec",
      "net_tx_bytes_per_sec",
      "net_json",
      "procs_total",
      "procs_running",
      "top_procs_json",
      "uptime_sec",
    ]) {
      assert.ok(hostColumns.has(name), `主机指标表缺少列 ${name}`);
    }
    assert.ok(
      sqlite
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_host_metrics_node_ts'",
        )
        .get(),
      "主机指标表缺少 (node_id, ts) 索引",
    );
  } finally {
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("数据库版本高于应用时拒绝降级启动", () => {
  const sqlite = new Database(":memory:");
  try {
    runMigrations(sqlite);
    sqlite
      .prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)")
      .run(CURRENT_SCHEMA_VERSION + 1, "future", 1);
    assert.throws(() => runMigrations(sqlite), /拒绝降级启动/);
    assert.equal(sqlite.inTransaction, false);
  } finally {
    sqlite.close();
  }
});

test("公开页升级保留已发布目标和别名，新增地址开关默认关闭", () => {
  const sqlite = new Database(":memory:");
  try {
    runMigrations(sqlite);
    sqlite.exec(`
      DROP TABLE show_targets;
      DROP TABLE show_settings;
      CREATE TABLE show_settings (id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE show_targets (target_id INTEGER PRIMARY KEY REFERENCES targets(id) ON DELETE CASCADE, alias TEXT NOT NULL);
      DELETE FROM schema_migrations WHERE version >= 18;
      INSERT INTO targets (id, name, host, created_at) VALUES (1, 'private', 'private.example.test', 1);
      INSERT INTO show_targets (target_id, alias) VALUES (1, '官网');
      INSERT INTO show_settings (id, enabled) VALUES (1, 1);
    `);
    runMigrations(sqlite);
    assert.deepEqual(sqlite.prepare("SELECT * FROM show_settings").get(), {
      id: 1, enabled: 1, show_addresses: 0, show_latency: 1, groups_json: "[]",
    });
    assert.deepEqual(sqlite.prepare("SELECT * FROM show_targets").get(), {
      target_id: 1, alias: "官网", published: 1, show_address: 0, group_id: null,
    });
  } finally {
    sqlite.close();
  }
});

test("v19 让存量目标和三类检查从版本 0 开始，重复迁移不重置版本或历史", () => {
  const sqlite = new Database(":memory:");
  try {
    runMigrations(sqlite);
    // 还原没有版本列的 v18 数据库，并在升级前写入真实样本字段。
    sqlite.exec(`
      ALTER TABLE targets DROP COLUMN settings_revision;
      ALTER TABLE targets DROP COLUMN probe_revision;
      ALTER TABLE targets DROP COLUMN ssl_revision;
      ALTER TABLE targets DROP COLUMN gfw_revision;
      ALTER TABLE probe_results DROP COLUMN revision;
      ALTER TABLE ssl_checks DROP COLUMN revision;
      ALTER TABLE gfw_checks DROP COLUMN revision;
      DELETE FROM schema_migrations WHERE version >= 19;
      INSERT INTO targets (id, name, host, created_at) VALUES (1, '旧站点', 'example.test', 100);
      INSERT INTO probe_results (target_id, ts, method, ok, latency_ms) VALUES (1, 101, 'tcp', 1, 17);
      INSERT INTO ssl_checks (target_id, ts, valid, status) VALUES (1, 102, 0, 'expired');
      INSERT INTO gfw_checks (target_id, ts, verdict) VALUES (1, 103, 'ok');
    `);
    runMigrations(sqlite);
    const versions = () => sqlite.prepare(
      "SELECT settings_revision, probe_revision, ssl_revision, gfw_revision FROM targets WHERE id = 1",
    ).get();
    const history = () => sqlite.prepare(`
      SELECT p.latency_ms, p.revision AS probe_revision, s.status, s.revision AS ssl_revision,
             g.verdict, g.revision AS gfw_revision
      FROM probe_results p
      JOIN ssl_checks s USING (target_id)
      JOIN gfw_checks g USING (target_id)
      WHERE p.target_id = 1
    `).all();
    const initial = { probe_revision: 0, ssl_revision: 0, gfw_revision: 0 };
    const samples = [{ ...initial, latency_ms: 17, status: "expired", verdict: "ok" }];
    assert.deepEqual(versions(), { ...initial, settings_revision: 0 });
    assert.deepEqual(history(), samples);

    sqlite.exec(`
      UPDATE targets SET settings_revision = 4, probe_revision = 3, ssl_revision = 2, gfw_revision = 1 WHERE id = 1;
      DELETE FROM schema_migrations WHERE version = 19;
    `);
    runMigrations(sqlite);
    runMigrations(sqlite);
    assert.deepEqual(versions(), { settings_revision: 4, probe_revision: 3, ssl_revision: 2, gfw_revision: 1 });
    assert.deepEqual(history(), samples);
    assert.equal(getMigrationRecords(sqlite).filter((record) => record.version === 19).length, 1);
  } finally {
    sqlite.close();
  }
});

test("v20 仅补齐缺失的有效主标签，保留已有关系、主分组和设置版本", (t) => {
  const sqlite = new Database(":memory:");
  t.after(() => { sqlite.close(); });
  runMigrations(sqlite);
  sqlite.exec(`
    DELETE FROM schema_migrations WHERE version >= 20;
    PRAGMA foreign_keys = OFF;
    INSERT INTO tags (id, name, created_at) VALUES (1, 'Alpha', 1), (2, 'Zulu', 1);
    INSERT INTO targets (id, name, host, created_at, tag_id, group_name, settings_revision) VALUES
      (1, '缺主关联', 'a.example.test', 1, 2, 'Zulu', 3),
      (2, '正常', 'b.example.test', 1, 2, 'Zulu', 4),
      (3, '标签已丢失', 'c.example.test', 1, 99, '旧标签', 5),
      (4, '未设主标签', 'd.example.test', 1, NULL, '', 6);
    INSERT INTO target_tags (target_id, tag_id) VALUES (1, 1), (2, 1), (2, 2), (4, 1);
    PRAGMA foreign_keys = ON;
  `);
  const settings = () => sqlite.prepare("SELECT tag_id, group_name, settings_revision FROM targets ORDER BY id").all();
  const before = settings();
  runMigrations(sqlite);
  sqlite.exec("DELETE FROM schema_migrations WHERE version = 20");
  runMigrations(sqlite);
  assert.deepEqual(settings(), before);
  assert.deepEqual(sqlite.prepare("SELECT target_id, tag_id FROM target_tags ORDER BY target_id, tag_id").raw().all(),
    [[1, 1], [1, 2], [2, 1], [2, 2], [4, 1]]);
  assert.equal(getMigrationRecords(sqlite).filter((row) => row.version === 20).length, 1);
});
