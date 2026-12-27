import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import type postgres from "postgres";
import { batches, copyData, sourceTables } from "../scripts/pg-import";
import { CURRENT_SCHEMA_VERSION, runMigrations } from "@/lib/db/migrate";

test("源库预检允许旧版缺公开页表，拒绝缺核心表或版本过新", (t) => {
  const source = new Database(":memory:");
  t.after(() => { source.close(); });
  runMigrations(source);
  source.exec("DROP TABLE show_settings; DROP TABLE show_targets;");
  const tables = sourceTables(source);
  assert.ok(tables.includes("targets"));
  assert.ok(!tables.includes("show_settings") && !tables.includes("show_targets"));
  source.exec("DROP TABLE target_tags");
  assert.throws(() => sourceTables(source), /缺少核心表 target_tags/);
  source.prepare("INSERT INTO schema_migrations VALUES (?, 'future', 1)").run(CURRENT_SCHEMA_VERSION + 1);
  assert.throws(() => sourceTables(source), /源库版本/);
});

test("分批读取时保留版本号和空值，布尔转换只处理源库已有列", (t) => {
  const source = new Database(":memory:");
  t.after(() => { source.close(); });
  source.exec(`
    CREATE TABLE ssl_checks (id INTEGER PRIMARY KEY, valid INTEGER, hostname_valid INTEGER, revision INTEGER);
    WITH RECURSIVE ids(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM ids WHERE i < 501)
    INSERT INTO ssl_checks SELECT i, 0, NULL, 7 FROM ids;
  `);
  const pages = [...batches(source, "ssl_checks")];
  assert.deepEqual(pages.map((page) => page.length), [500, 1]);
  assert.deepEqual(pages[1][0], { id: 501, valid: false, hostname_valid: null, revision: 7 });
});

// 只模拟 PostgreSQL 事务，源库使用真实 SQLite 表及自增序列。
function transaction({
  counts = {}, sequences = {}, refs = {}, mode = "add",
}: {
  counts?: Record<string, number>;
  sequences?: Record<string, { highest: number | null; last_value: number; is_called: boolean }>;
  refs?: { targets?: number; incidents?: number };
  mode?: "add" | "conflict" | "skip";
} = {}) {
  const restarts: string[] = [];
  const tx = Object.assign((parts: unknown, table: string, rows: unknown[]) => {
    if (!Array.isArray(parts) || !("raw" in parts)) return parts;
    const query = parts.join("?").trim();
    if (query.startsWith("SELECT count")) return [{ total: counts[table] ?? 0 }];
    if (query.startsWith("SELECT max(target_id)")) return [refs];
    if (query.startsWith("SELECT (SELECT max")) {
      return [sequences[table] ?? { highest: null, last_value: 1, is_called: false }];
    }
    assert.match(query, /^INSERT INTO/);
    if (mode === "conflict") throw Object.assign(new Error("duplicate"), { code: "23505" });
    if (mode === "add") counts[table] = (counts[table] ?? 0) + rows.length;
  }, { unsafe: (query: string) => {
    if (query.startsWith("LOCK TABLE")) return;
    assert.match(query, /^ALTER SEQUENCE/);
    restarts.push(query);
  } }) as unknown as postgres.TransactionSql;
  return { tx, restarts };
}

test("直接导入只读 v19 副本时补齐主标签，新增行数包含修复项且源库不变", async (t) => {
  const source = new Database(":memory:");
  t.after(() => { source.close(); });
  runMigrations(source);
  source.exec(`
    DELETE FROM schema_migrations WHERE version >= 20;
    INSERT INTO tags (id, name, created_at) VALUES (1, 'Alpha', 1), (2, 'Zulu', 1);
    INSERT INTO targets (id, name, host, created_at, tag_id) VALUES
      (1, '缺主关联', 'a.example.test', 1, 2), (2, '已有主关联', 'b.example.test', 1, 1);
    INSERT INTO target_tags (target_id, tag_id) VALUES (1, 1), (2, 1);
    INSERT INTO ssl_checks (target_id, ts, valid, not_after) VALUES (1, 1, 1, 4102444800);
    PRAGMA query_only = ON;
  `);
  const rows = [...batches(source, "target_tags")].flat();
  assert.deepEqual(rows.map((row) => [row.target_id, row.tag_id]).sort(), [[1, 1], [1, 2], [2, 1]]);
  assert.equal([...batches(source, "ssl_checks")][0][0].not_after, 4_102_444_800);
  const { tx } = transaction();
  const report = await copyData(source, tx, sourceTables(source));
  assert.equal(report.find(({ table }) => table === "target_tags")?.added, 3);
  assert.equal(source.prepare("SELECT count(*) FROM target_tags").pluck().get(), 2);
});

test("合并按增量核对并保留实例状态，冲突或少写时抛错使调用方回滚", async (t) => {
  const source = new Database(":memory:");
  t.after(() => { source.close(); });
  runMigrations(source);
  source.exec("INSERT INTO targets (id, name, host, created_at) VALUES (2, 'new', 'new.example.test', 1)");

  const copy = (mode: "add" | "conflict" | "skip") => {
    const { tx } = transaction({
      counts: { targets: 1 }, sequences: { targets: { highest: 1, last_value: 2, is_called: false } }, mode,
    });
    return copyData(source, tx, ["targets", "show_targets", "show_settings", "service_heartbeats", "job_statuses"]);
  };
  assert.deepEqual(await copy("add"), [{ table: "targets", added: 1 }]);
  await assert.rejects(copy("conflict"), /targets 存在主键或唯一值冲突/);
  await assert.rejects(copy("skip"), /targets 行数不符/);

  source.pragma("foreign_keys = OFF");
  source.exec("INSERT INTO probe_results (target_id, ts, method, ok) VALUES (1, 1, 'tcp', 1)");
  const { tx } = transaction({ counts: { targets: 1 } });
  await assert.rejects(copyData(source, tx, ["probe_results"]), /probe_results 存在无效外键/);
});

test("空库允许首个 ID，已删除的目标、事件和已清空的通知仍保留自增位置", async (t) => {
  const source = new Database(":memory:");
  t.after(() => { source.close(); });
  runMigrations(source);
  source.pragma("foreign_keys = ON");
  source.exec(`
    INSERT INTO targets (id, name, host, created_at) VALUES (1, 'first', 'example.test', 1), (9, 'old', 'old.test', 1);
    INSERT INTO incidents (id, target_id, kind, summary, started_at) VALUES (12, 9, 'down', 'failed', 1);
    INSERT INTO notification_outbox (id, dedup_key, ts, kind, action, severity, target_id, incident_id, title, body, payload)
      VALUES (22, 'down:open:12', 1, 'down', 'open', 'critical', 9, 12, 'title', 'body', '{}');
    DELETE FROM targets WHERE id = 9;
    DELETE FROM notification_outbox;
  `);
  const { tx, restarts } = transaction();
  assert.deepEqual(await copyData(source, tx, ["targets", "incidents", "notification_outbox"]), [
    { table: "targets", added: 1 }, { table: "incidents", added: 0 }, { table: "notification_outbox", added: 0 },
  ]);
  assert.deepEqual(restarts, [
    "ALTER SEQUENCE targets_id_seq RESTART WITH 10",
    "ALTER SEQUENCE incidents_id_seq RESTART WITH 13",
    "ALTER SEQUENCE notification_outbox_id_seq RESTART WITH 23",
  ]);
});

test("合并不能复用 PG 已删目标编号，也不能让任一端的通知指向另一端的对象", async (t) => {
  const source = new Database(":memory:");
  t.after(() => { source.close(); });
  runMigrations(source);
  source.exec("INSERT INTO targets (id, name, host, created_at) VALUES (7, 'new', 'new.test', 1)");
  const deleted = transaction({ sequences: { targets: { highest: null, last_value: 7, is_called: true } } });
  await assert.rejects(copyData(source, deleted.tx, ["targets"]), /targets 编号 7.*空库/);
  const pgHistory = transaction({ counts: { notification_outbox: 1 }, refs: { targets: 7 } });
  await assert.rejects(copyData(source, pgHistory.tx, ["targets"]), /targets 编号 7.*历史通知/);

  source.exec(`
    INSERT INTO notification_outbox (id, dedup_key, ts, kind, action, severity, target_id, incident_id, title, body, payload)
      VALUES (40, 'down:open:8', 1, 'down', 'open', 'critical', 6, 8, 'title', 'body', '{}');
  `);
  const live = transaction({ sequences: { incidents: { highest: 8, last_value: 1, is_called: false } } });
  await assert.rejects(copyData(source, live.tx, ["targets", "incidents", "notification_outbox"]), /incidents 编号 8.*历史通知/);
  assert.deepEqual(live.restarts, []);

  const empty = transaction();
  await copyData(source, empty.tx, ["targets", "incidents", "notification_outbox"]);
  assert.ok(empty.restarts.includes("ALTER SEQUENCE incidents_id_seq RESTART WITH 9"));
});

test("已有通知游标不能跳过导入行，保留较高的 PG 序列并允许安全追加", async (t) => {
  const source = new Database(":memory:");
  t.after(() => { source.close(); });
  runMigrations(source);
  source.exec(`
    INSERT INTO notification_outbox (id, dedup_key, ts, kind, action, severity, title, body, payload)
      VALUES (15, 'test', 1, 'down', 'open', 'critical', 'title', 'body', '{}');
  `);
  const { tx, restarts } = transaction({ sequences: {
    notification_outbox: { highest: null, last_value: 20, is_called: true },
    targets: { highest: null, last_value: 100, is_called: true },
  } });
  await assert.rejects(copyData(source, tx, ["notification_outbox"]), /notification_outbox 编号 15.*拉取游标.*空库/);
  source.exec("UPDATE notification_outbox SET id = 21");
  await copyData(source, tx, ["targets", "notification_outbox"]);
  assert.deepEqual(restarts, ["ALTER SEQUENCE notification_outbox_id_seq RESTART WITH 22"]);
});
