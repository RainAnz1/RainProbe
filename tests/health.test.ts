import assert from "node:assert/strict";
import { before, test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "server-ssl-health-"));

type DbModule = typeof import("@/lib/db");
type HealthModule = typeof import("@/lib/health");
type IncidentsModule = typeof import("@/lib/jobs/incidents");

let db: DbModule["db"];
let schema: DbModule["schema"];
let health: HealthModule;
let resolveIncidentsForTargetSettings: IncidentsModule["resolveIncidentsForTargetSettings"];

before(async () => {
  const dbMod = await import("@/lib/db");
  db = dbMod.db;
  schema = dbMod.schema;
  health = await import("@/lib/health");
  resolveIncidentsForTargetSettings = (await import("@/lib/jobs/incidents"))
    .resolveIncidentsForTargetSettings;
});

test("worker heartbeat: 未启动、正常与过期状态", () => {
  health.assertDatabaseHealthy();
  assert.equal(health.getWorkerHealth().status, "starting");

  health.recordServiceHeartbeat("worker", { state: "running" });
  const current = health.getWorkerHealth();
  assert.equal(current.status, "healthy");
  assert.ok(current.lastSeenAt !== null);

  const staleAt = (current.lastSeenAt ?? 0) + health.WORKER_STALE_AFTER_SECONDS + 1;
  assert.equal(health.getWorkerHealth(staleAt).status, "stale");
});

test("停用目标关闭全部进行中事件", () => {
  const now = Math.floor(Date.now() / 1000);
  const inserted = db
    .insert(schema.targets)
    .values({
      name: "disabled",
      host: "example.com",
      port: 443,
      kind: "domain",
      groupName: "",
      checkMethod: "tcp",
      enabled: true,
      sslMonitor: true,
      createdAt: now,
    })
    .run();
  const targetId = Number(inserted.lastInsertRowid);
  db.insert(schema.incidents)
    .values([
      { targetId, kind: "down", summary: "down", startedAt: now - 30 },
      { targetId, kind: "ssl", summary: "ssl", startedAt: now - 20 },
    ])
    .run();

  assert.equal(
    resolveIncidentsForTargetSettings(targetId, { enabled: false, sslMonitor: true }, now),
    2,
  );
  assert.ok(db.select().from(schema.incidents).all().every((row) => row.resolvedAt === now));
});

test("关闭 SSL 监控只关闭 SSL 事件", () => {
  const now = Math.floor(Date.now() / 1000);
  const inserted = db
    .insert(schema.targets)
    .values({
      name: "ssl-off",
      host: "example.net",
      port: 443,
      kind: "domain",
      groupName: "",
      checkMethod: "tcp",
      enabled: true,
      sslMonitor: true,
      createdAt: now,
    })
    .run();
  const targetId = Number(inserted.lastInsertRowid);
  db.insert(schema.incidents)
    .values([
      { targetId, kind: "down", summary: "down", startedAt: now - 30 },
      { targetId, kind: "ssl", summary: "ssl", startedAt: now - 20 },
    ])
    .run();

  assert.equal(
    resolveIncidentsForTargetSettings(targetId, { enabled: true, sslMonitor: false }, now),
    1,
  );
  const rows = db.select().from(schema.incidents).all().filter((row) => row.targetId === targetId);
  assert.equal(rows.find((row) => row.kind === "down")?.resolvedAt, null);
  assert.equal(rows.find((row) => row.kind === "ssl")?.resolvedAt, now);
});
