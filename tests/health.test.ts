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

test("worker heartbeat: 未启动、正常与过期状态", async () => {
  await health.assertDatabaseHealthy();
  assert.equal((await health.getWorkerHealth()).status, "starting");

  await health.recordServiceHeartbeat("worker", { state: "running" });
  const current = await health.getWorkerHealth();
  assert.equal(current.status, "healthy");
  assert.ok(current.lastSeenAt !== null);

  const staleAt = (current.lastSeenAt ?? 0) + health.WORKER_STALE_AFTER_SECONDS + 1;
  assert.equal((await health.getWorkerHealth(staleAt)).status, "stale");
});

test("任务运行状态记录连续失败，并在成功后清零", async () => {
  const startedAt = 1_000;
  await health.recordJobStarted("probe", startedAt);
  assert.equal(
    health.classifyJobStatus(
      { lastStartedAt: startedAt, lastSuccessAt: null, lastFailureAt: null, consecutiveFailures: 0 },
      startedAt + 1,
      900,
    ),
    "running",
  );

  await health.recordJobFailed("probe", startedAt, new Error("first"), startedAt + 2);
  await health.recordJobFailed("probe", startedAt + 3, new Error("second"), startedAt + 4);
  let probe = (await health.getJobHealth(startedAt + 5)).find((job) => job.name === "probe");
  assert.equal(probe?.status, "failing");
  assert.equal(probe?.consecutiveFailures, 2);
  assert.equal((await health.getWorkerHealth()).consecutiveFailures, 2);

  await health.recordJobSucceeded("probe", startedAt + 6, startedAt + 8);
  probe = (await health.getJobHealth(startedAt + 9)).find((job) => job.name === "probe");
  assert.equal(probe?.status, "healthy");
  assert.equal(probe?.consecutiveFailures, 0);
  assert.equal(probe?.lastError, null);
});

test("任务超过允许周期未成功会标为逾期", () => {
  assert.equal(
    health.classifyJobStatus(
      { lastStartedAt: 100, lastSuccessAt: 110, lastFailureAt: null, consecutiveFailures: 0 },
      1_011,
      900,
    ),
    "overdue",
  );
});

test("已停用的备份任务不会保留历史失败告警", async () => {
  await health.recordJobFailed("backup", 100, new Error("disabled failure"), 101);
  await health.recordJobFailed("backup", 102, new Error("disabled failure"), 103);
  await health.recordJobFailed("backup", 104, new Error("disabled failure"), 105);
  process.env.BACKUP_ENABLED = "false";
  try {
    assert.equal((await health.getJobHealth(106)).find((job) => job.name === "backup")?.status, "disabled");
    assert.equal((await health.getWorkerHealth()).failingJobs, 0);
  } finally {
    delete process.env.BACKUP_ENABLED;
    await health.recordJobSucceeded("backup", 106, 107);
  }
});

test("停用目标关闭全部进行中事件", async () => {
  const now = Math.floor(Date.now() / 1000);
  const [row] = await db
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
    .returning({ id: schema.targets.id });
  const targetId = row.id;
  await db.insert(schema.incidents)
    .values([
      { targetId, kind: "down", summary: "down", startedAt: now - 30 },
      { targetId, kind: "ssl", summary: "ssl", startedAt: now - 20 },
    ]);

  assert.equal(
    await resolveIncidentsForTargetSettings(targetId, { enabled: false, sslMonitor: true }, now),
    2,
  );
  assert.ok((await db.select().from(schema.incidents)).every((r) => r.resolvedAt === now));
});

test("关闭 SSL 监控只关闭 SSL 事件", async () => {
  const now = Math.floor(Date.now() / 1000);
  const [row] = await db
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
    .returning({ id: schema.targets.id });
  const targetId = row.id;
  await db.insert(schema.incidents)
    .values([
      { targetId, kind: "down", summary: "down", startedAt: now - 30 },
      { targetId, kind: "ssl", summary: "ssl", startedAt: now - 20 },
    ]);

  assert.equal(
    await resolveIncidentsForTargetSettings(targetId, { enabled: true, sslMonitor: false }, now),
    1,
  );
  const rows = (await db.select().from(schema.incidents)).filter((r) => r.targetId === targetId);
  assert.equal(rows.find((r) => r.kind === "down")?.resolvedAt, null);
  assert.equal(rows.find((r) => r.kind === "ssl")?.resolvedAt, now);
});
