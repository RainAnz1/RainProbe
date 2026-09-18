import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import {
  createOnlineBackup,
  listBackups,
  pruneOrphanedSidecars,
  resolveBackupPath,
  restoreDatabaseFromBackup,
  verifyDatabaseFile,
} from "@/lib/db/backup";
import { CURRENT_SCHEMA_VERSION, runMigrations } from "@/lib/db/migrate";

function seedDatabase(filePath: string): Database.Database {
  const sqlite = new Database(filePath);
  sqlite.pragma("foreign_keys = ON");
  runMigrations(sqlite);
  sqlite.prepare("INSERT INTO targets (name, host, created_at) VALUES (?, ?, ?)").run(
    "before-backup",
    "example.com",
    1,
  );
  sqlite
    .prepare(
      "INSERT INTO probe_results (target_id, ts, method, ok, latency_ms) VALUES (1, 2, 'tcp', 1, 20)",
    )
    .run();
  sqlite
    .prepare(
      "INSERT INTO incidents (target_id, kind, summary, started_at) VALUES (1, 'down', 'test', 3)",
    )
    .run();
  return sqlite;
}

test("在线备份可校验、恢复，并保留恢复前快照", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "server-ssl-backup-"));
  const databasePath = path.join(dir, "server-ssl.db");
  const backupDir = path.join(dir, "backups");
  let sqlite = seedDatabase(databasePath);
  try {
    const created = await createOnlineBackup(sqlite, {
      backupDir,
      retention: 10,
      now: new Date("2026-09-14T01:02:03.004Z"),
    });
    assert.equal(created.verification.ok, true);
    assert.equal(created.verification.schemaVersion, CURRENT_SCHEMA_VERSION);
    assert.deepEqual(created.verification.counts, {
      targets: 1,
      probe_results: 1,
      incidents: 1,
    });

    sqlite.prepare("UPDATE targets SET name = 'after-backup' WHERE id = 1").run();
    sqlite.close();
    const restored = await restoreDatabaseFromBackup({
      name: created.name,
      confirmOffline: true,
      backupDir,
      databasePath,
      now: new Date("2026-09-14T02:00:00.000Z"),
    });
    assert.equal(restored.verification.ok, true);
    assert.ok(restored.preRestoreBackup?.startsWith("server-ssl-pre-restore-"));

    sqlite = new Database(databasePath, { readonly: true });
    const row = sqlite.prepare("SELECT name FROM targets WHERE id = 1").get() as { name: string };
    assert.equal(row.name, "before-backup");
    sqlite.close();

    const preRestore = verifyDatabaseFile(resolveBackupPath(restored.preRestoreBackup!, backupDir));
    assert.equal(preRestore.ok, true);
    assert.deepEqual(preRestore.counts, { targets: 1, probe_results: 1, incidents: 1 });
  } finally {
    if (sqlite.open) sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("备份完成后不留 -shm/-wal 附属文件，历史孤儿文件也被清除", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "server-ssl-sidecar-"));
  const databasePath = path.join(dir, "server-ssl.db");
  const backupDir = path.join(dir, "backups");
  const sqlite = seedDatabase(databasePath);
  try {
    // 预置两对历史孤儿文件，模拟之前进程异常退出留下的残留。
    const { mkdirSync: mkdir, writeFileSync: write } = await import("node:fs");
    mkdir(backupDir, { recursive: true });
    write(path.join(backupDir, "server-ssl-20260101T000000000Z.sqlite.partial-99999-shm"), "");
    write(path.join(backupDir, "server-ssl-20260101T000000000Z.sqlite.partial-99999-wal"), "");

    await createOnlineBackup(sqlite, { backupDir, retention: 10, now: new Date("2026-09-18T10:00:00.000Z") });

    const { readdirSync } = await import("node:fs");
    const remaining = readdirSync(backupDir).filter(
      (f) => f.includes(".partial-") && (f.endsWith("-shm") || f.endsWith("-wal")),
    );
    assert.equal(remaining.length, 0, `残留附属文件：${remaining.join(", ")}`);

    // pruneOrphanedSidecars 单独调用对空目录和无孤儿目录都应安全返回空数组。
    assert.deepEqual(pruneOrphanedSidecars(backupDir), []);
    assert.deepEqual(pruneOrphanedSidecars(path.join(dir, "nonexistent")), []);
  } finally {
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("备份保留数量生效，非法文件和路径会被拒绝", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "server-ssl-retention-"));
  const databasePath = path.join(dir, "server-ssl.db");
  const backupDir = path.join(dir, "backups");
  const sqlite = seedDatabase(databasePath);
  try {
    await createOnlineBackup(sqlite, {
      backupDir,
      retention: 2,
      now: new Date("2026-09-14T01:00:00.000Z"),
    });
    await createOnlineBackup(sqlite, {
      backupDir,
      retention: 2,
      now: new Date("2026-09-14T02:00:00.000Z"),
    });
    const third = await createOnlineBackup(sqlite, {
      backupDir,
      retention: 2,
      now: new Date("2026-09-14T03:00:00.000Z"),
    });
    assert.equal(listBackups(backupDir).length, 2);
    assert.equal(third.pruned.length, 1);
    assert.throws(() => resolveBackupPath("../server-ssl.db", backupDir), /文件名无效/);

    const corrupt = path.join(dir, "corrupt.sqlite");
    writeFileSync(corrupt, "not a sqlite database");
    assert.equal(verifyDatabaseFile(corrupt).ok, false);
    await assert.rejects(
      restoreDatabaseFromBackup({
        name: third.name,
        confirmOffline: false,
        backupDir,
        databasePath,
      }),
      /只允许离线执行/,
    );
  } finally {
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
