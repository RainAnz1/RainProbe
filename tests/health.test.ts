import assert from "node:assert/strict";
import { before, test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.DATABASE_TYPE = "sqlite";
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "server-ssl-health-"));

type DbModule = typeof import("@/lib/db");
type HealthModule = typeof import("@/lib/health");

let db: DbModule["db"];
let schema: DbModule["schema"];
let health: HealthModule;

before(async () => {
  const dbMod = await import("@/lib/db");
  db = dbMod.db;
  schema = dbMod.schema;
  health = await import("@/lib/health");
});

test("综合健康：心跳中断优先，任务失败或逾期时在线也要提示", () => {
  const online = { status: "healthy", failingJobs: 0 } as const;
  assert.equal(health.getMonitoringHealth({ status: "starting", failingJobs: 0 }, []), "degraded");
  assert.equal(health.getMonitoringHealth(online, [{ status: "pending" }, { status: "running" }]), "healthy");
  assert.equal(health.getMonitoringHealth(online, [{ status: "overdue" }]), "degraded");
  assert.equal(health.getMonitoringHealth(online, [{ status: "failing" }]), "degraded");
  assert.equal(health.getMonitoringHealth({ ...online, failingJobs: 1 }, []), "degraded");
  assert.equal(health.getMonitoringHealth({ status: "stale", failingJobs: 1 }, [{ status: "overdue" }]), "unhealthy");
});

test("worker heartbeat: 未启动、正常与过期状态及匿名健康摘要", async (t) => {
  const previousAuth = process.env.AUTH_ENABLED;
  process.env.AUTH_ENABLED = "true";
  t.after(() => {
    if (previousAuth === undefined) delete process.env.AUTH_ENABLED;
    else process.env.AUTH_ENABLED = previousAuth;
  });
  const { GET } = await import("@/app/api/health/route");
  const request = () => GET(new Request("http://test/api/health"));
  let now = Math.floor(Date.now() / 1000);
  t.mock.method(Date, "now", () => now * 1000);
  await health.assertDatabaseHealthy();
  assert.equal((await health.getWorkerHealth()).status, "starting");
  const starting = await request();
  assert.equal(starting.status, 200);
  assert.deepEqual(await starting.json(), { ok: true, status: "degraded", ts: now, database: "healthy" });

  await health.recordServiceHeartbeat("worker", { state: "running" });
  const current = await health.getWorkerHealth();
  assert.equal(current.status, "healthy");
  assert.equal(current.lastSeenAt, now);
  now += health.WORKER_STALE_AFTER_SECONDS;
  const online = await request();
  assert.equal(online.status, 200);
  assert.deepEqual(await online.json(), { ok: true, status: "healthy", ts: now, database: "healthy" });

  now += 1;
  assert.equal((await health.getWorkerHealth()).status, "stale");
  const stale = await request();
  assert.equal(stale.status, 503);
  assert.deepEqual(await stale.json(), { ok: false, status: "unhealthy", ts: now, database: "healthy" });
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

test("停用目标关闭全部进行中事件", async (t) => {
  const { setTargetsEnabled } = await import("@/lib/target-settings");
  const now = Math.floor(Date.now() / 1000);
  t.mock.method(Date, "now", () => now * 1000);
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

  assert.equal(await setTargetsEnabled([targetId], false), 1);
  const incidents = await db.select().from(schema.incidents);
  assert.equal(incidents.length, 2);
  assert.ok(incidents.every((r) => r.resolvedAt === now));
});

test("历史任务失败不再影响系统健康", async () => {
  const before = await health.getWorkerHealth();
  await db.insert(schema.jobStatuses).values({ name: "backup", consecutiveFailures: 3 });
  assert.equal((await health.getWorkerHealth()).failingJobs, before.failingJobs);
  assert.ok(!(await health.getJobHealth()).some((job) => String(job.name) === "backup"));
});
