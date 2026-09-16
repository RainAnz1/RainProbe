import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import { runMigrations } from "@/lib/db/migrate";
import { validateTargetInput } from "@/lib/validate";

function setupDb() {
  const dir = mkdtempSync(path.join(tmpdir(), "server-ssl-multitag-"));
  const sqlite = new Database(path.join(dir, "test.db"));
  // 建立最小历史表结构，让 runMigrations 跑全部迁移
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
  `);
  runMigrations(sqlite);
  return { sqlite, dir };
}

test("multi-tag: 迁移 v15 创建 target_tags 表", () => {
  const { sqlite, dir } = setupDb();
  try {
    const tables = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='target_tags'")
      .all();
    assert.equal(tables.length, 1, "target_tags 表应该存在");

    const columns = sqlite.pragma("table_info(target_tags)") as Array<{ name: string }>;
    const names = new Set(columns.map((c) => c.name));
    assert.ok(names.has("target_id"));
    assert.ok(names.has("tag_id"));
  } finally {
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("multi-tag: 旧 tagId 数据种子到 junction 表", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "server-ssl-multitag-seed-"));
  const sqlite = new Database(path.join(dir, "test.db"));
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
        ts INTEGER NOT NULL, method TEXT NOT NULL, ok INTEGER NOT NULL,
        latency_ms INTEGER, error TEXT
      );
      CREATE TABLE ssl_checks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        target_id INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
        ts INTEGER NOT NULL, issuer TEXT, subject TEXT, not_before INTEGER,
        not_after INTEGER, days_left INTEGER, valid INTEGER NOT NULL, error TEXT
      );
      INSERT INTO targets (name, host, group_name, created_at) VALUES ('s1', 'a.com', '生产', 1);
      INSERT INTO targets (name, host, group_name, created_at) VALUES ('s2', 'b.com', '', 1);
    `);
    runMigrations(sqlite);

    // s1 有标签 '生产'，应该被种子到 target_tags
    const s1Row = sqlite.prepare("SELECT * FROM targets WHERE name='s1'").get() as Record<string, unknown>;
    assert.ok(s1Row.tag_id != null, "s1 tag_id 应该被迁移填充");

    const junctions = sqlite
      .prepare("SELECT * FROM target_tags WHERE target_id = ?")
      .all(s1Row.id) as Array<{ target_id: number; tag_id: number }>;
    assert.equal(junctions.length, 1, "s1 应有 1 条 junction 记录");
    assert.equal(junctions[0].tag_id, s1Row.tag_id);

    // s2 无标签，不应有 junction 记录
    const s2Row = sqlite.prepare("SELECT * FROM targets WHERE name='s2'").get() as Record<string, unknown>;
    const s2Junctions = sqlite
      .prepare("SELECT * FROM target_tags WHERE target_id = ?")
      .all(s2Row.id);
    assert.equal(s2Junctions.length, 0, "s2 不应有 junction 记录");
  } finally {
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("multi-tag: 删除目标 CASCADE 清理 junction 行", () => {
  const { sqlite, dir } = setupDb();
  try {
    const now = Math.floor(Date.now() / 1000);
    sqlite.prepare("INSERT INTO tags (name, created_at) VALUES (?, ?)").run("test-tag", now);
    const tagId = (sqlite.prepare("SELECT id FROM tags WHERE name='test-tag'").get() as { id: number }).id;
    sqlite.prepare(
      "INSERT INTO targets (name, host, port, kind, group_name, tag_id, check_method, enabled, ssl_monitor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run("t1", "example.com", 443, "domain", "test-tag", tagId, "tcp", 1, 1, now);
    const targetId = (sqlite.prepare("SELECT id FROM targets WHERE name='t1'").get() as { id: number }).id;
    sqlite.prepare("INSERT INTO target_tags (target_id, tag_id) VALUES (?, ?)").run(targetId, tagId);

    // Verify junction exists
    let junctions = sqlite.prepare("SELECT * FROM target_tags WHERE target_id = ?").all(targetId);
    assert.equal(junctions.length, 1);

    // Delete target → CASCADE should clean junction
    sqlite.prepare("DELETE FROM targets WHERE id = ?").run(targetId);
    junctions = sqlite.prepare("SELECT * FROM target_tags WHERE target_id = ?").all(targetId);
    assert.equal(junctions.length, 0, "CASCADE 应清理 junction 行");
  } finally {
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("multi-tag: 删除标签 CASCADE 清理 junction 行", () => {
  const { sqlite, dir } = setupDb();
  try {
    const now = Math.floor(Date.now() / 1000);
    sqlite.prepare("INSERT INTO tags (name, created_at) VALUES (?, ?)").run("del-tag", now);
    const tagId = (sqlite.prepare("SELECT id FROM tags WHERE name='del-tag'").get() as { id: number }).id;
    sqlite.prepare(
      "INSERT INTO targets (name, host, port, kind, group_name, tag_id, check_method, enabled, ssl_monitor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run("t2", "example.com", 443, "domain", "del-tag", tagId, "tcp", 1, 1, now);
    const targetId = (sqlite.prepare("SELECT id FROM targets WHERE name='t2'").get() as { id: number }).id;
    sqlite.prepare("INSERT INTO target_tags (target_id, tag_id) VALUES (?, ?)").run(targetId, tagId);

    // Delete tag → CASCADE should clean junction
    sqlite.prepare("DELETE FROM tags WHERE id = ?").run(tagId);
    const junctions = sqlite.prepare("SELECT * FROM target_tags WHERE tag_id = ?").all(tagId);
    assert.equal(junctions.length, 0, "CASCADE 应清理 junction 行");
  } finally {
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("multi-tag: tagIds 验证", () => {
  // tagIds 数组正常
  const r1 = validateTargetInput({ name: "a", host: "example.com", tagIds: [1, 2, 3] });
  assert.ok(r1.ok);
  assert.deepEqual(r1.value.tagIds, [1, 2, 3]);

  // tagIds 去重
  const r2 = validateTargetInput({ name: "a", host: "example.com", tagIds: [1, 1, 2] });
  assert.ok(r2.ok);
  assert.deepEqual(r2.value.tagIds, [1, 2]);

  // tagIds 中无效值
  const r3 = validateTargetInput({ name: "a", host: "example.com", tagIds: [0] });
  assert.ok(!r3.ok);

  // tagIds 超过 20 限制
  const r4 = validateTargetInput({
    name: "a",
    host: "example.com",
    tagIds: Array.from({ length: 21 }, (_, i) => i + 1),
  });
  assert.ok(!r4.ok);

  // tagId → tagIds 向后兼容
  const r5 = validateTargetInput({ name: "a", host: "example.com", tagId: 5 });
  assert.ok(r5.ok);
  assert.deepEqual(r5.value.tagIds, [5]);

  // 空 tagIds
  const r6 = validateTargetInput({ name: "a", host: "example.com", tagIds: [] });
  assert.ok(r6.ok);
  assert.deepEqual(r6.value.tagIds, []);
});
