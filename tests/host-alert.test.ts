import assert from "node:assert/strict";
import { before, test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq, isNull, like } from "drizzle-orm";

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "server-ssl-host-alert-"));

type DbModule = typeof import("@/lib/db");
let db: DbModule["db"];
let schema: DbModule["schema"];
let runHostAlertCheck: typeof import("@/lib/jobs/host-alert")["runHostAlertCheck"];

before(async () => {
  process.env.ALERT_WEBHOOK_URL = "http://127.0.0.1:9/hook";
  process.env.HOST_ALERT_SUSTAINED_MIN = "3";
  process.env.HOST_ALERT_DISK_PCT = "90";
  process.env.HOST_ALERT_MEM_PCT = "90";
  process.env.HOST_ALERT_LOAD_RATIO = "2";
  delete process.env.HOST_ALERT_ENABLED;
  const dbMod = await import("@/lib/db");
  db = dbMod.db;
  schema = dbMod.schema;
  runHostAlertCheck = (await import("@/lib/jobs/host-alert")).runHostAlertCheck;
});

let nc = 0;
function addNode(opts: { enabled?: boolean } = {}): string {
  nc += 1;
  const id = `ha-node-${nc}`;
  const now = Math.floor(Date.now() / 1000);
  db.insert(schema.probeNodes).values({
    id, name: `节点${nc}`, region: "cn", tokenHash: `h${nc}`,
    isBuiltin: false, enabled: opts.enabled ?? true,
    lastSeenAt: now, registeredAt: now,
  }).run();
  return id;
}

function putMetrics(nodeId: string, v: {
  disk?: number | null; mem?: number | null;
  load5?: number | null; cpuCount?: number | null; stale?: boolean;
}) {
  const now = Math.floor(Date.now() / 1000);
  db.insert(schema.hostMetrics).values({
    nodeId, ts: v.stale ? now - 300 : now, platform: "linux",
    diskMaxUsedPct: v.disk ?? null, memUsedPct: v.mem ?? null,
    load5: v.load5 ?? null,
    cpuCount: "cpuCount" in v ? v.cpuCount ?? null : 4,
  }).run();
}

function opens(nodeId: string) {
  return db.select().from(schema.hostAlerts)
    .where(and(eq(schema.hostAlerts.nodeId, nodeId), isNull(schema.hostAlerts.resolvedAt)))
    .all();
}

function logs(pattern: string) {
  return db.select().from(schema.alertsLog)
    .where(like(schema.alertsLog.dedupKey, pattern)).all();
}

function clearMetrics(nodeId: string) {
  db.delete(schema.hostMetrics).where(eq(schema.hostMetrics.nodeId, nodeId)).run();
}

test("单次尖峰不触发通知，只创建跟踪行", async () => {
  const id = addNode();
  putMetrics(id, { disk: 95 });
  await runHostAlertCheck();
  const a = opens(id);
  assert.equal(a.length, 1);
  assert.equal(a[0].consecutiveCount, 1);
  assert.equal(logs("host:disk:open:%").length, 0);
});

test("连续超限达到 sustainedMinutes 时发送 open 告警", async () => {
  const id = addNode();
  putMetrics(id, { disk: 95 });
  for (let i = 0; i < 3; i++) await runHostAlertCheck();
  const a = opens(id);
  assert.equal(a.length, 1);
  assert.equal(a[0].consecutiveCount, 3);
  assert.ok(logs(`host:disk:open:${a[0].id}`).length > 0);
});

test("恢复时发送 resolved 告警", async () => {
  const id = addNode();
  putMetrics(id, { disk: 95 });
  for (let i = 0; i < 3; i++) await runHostAlertCheck();
  const [alert] = opens(id);
  clearMetrics(id);
  putMetrics(id, { disk: 85 });
  await runHostAlertCheck();
  const row = db.select().from(schema.hostAlerts)
    .where(eq(schema.hostAlerts.id, alert.id)).get()!;
  assert.ok(row.resolvedAt);
  assert.ok(logs(`host:disk:resolved:${alert.id}`).length > 0);
});

test("load 阈值使用 cpuCount", async () => {
  const id = addNode();
  putMetrics(id, { load5: 9, cpuCount: 4 });
  await runHostAlertCheck();
  assert.equal(opens(id).length, 1);
  assert.equal(opens(id)[0].metricKind, "load");
});

test("cpuCount 为 null 时跳过 load 检查", async () => {
  const id = addNode();
  putMetrics(id, { load5: 100, cpuCount: null });
  await runHostAlertCheck();
  assert.equal(opens(id).length, 0);
});

test("陈旧指标不触发新告警", async () => {
  const id = addNode();
  putMetrics(id, { disk: 99, stale: true });
  await runHostAlertCheck();
  assert.equal(opens(id).length, 0);
});

test("null 值不误判为超限", async () => {
  const id = addNode();
  putMetrics(id, { disk: null, mem: null, load5: null });
  await runHostAlertCheck();
  assert.equal(opens(id).length, 0);
});

test("HOST_ALERT_ENABLED=false 时不运行", async () => {
  process.env.HOST_ALERT_ENABLED = "false";
  try {
    const id = addNode();
    putMetrics(id, { disk: 99 });
    await runHostAlertCheck();
    assert.equal(opens(id).length, 0);
  } finally {
    delete process.env.HOST_ALERT_ENABLED;
  }
});

test("未达持续阈值就恢复 → 静默关闭，不通知", async () => {
  const id = addNode();
  putMetrics(id, { mem: 95 });
  await runHostAlertCheck();
  const [t] = opens(id);
  assert.ok(t);
  clearMetrics(id);
  putMetrics(id, { mem: 80 });
  await runHostAlertCheck();
  assert.equal(opens(id).length, 0);
  assert.equal(logs(`host:mem:resolved:${t.id}`).length, 0, "不应发通知");
});

test("陈旧指标不恢复已开告警", async () => {
  const id = addNode();
  putMetrics(id, { disk: 95 });
  for (let i = 0; i < 3; i++) await runHostAlertCheck();
  assert.equal(opens(id).length, 1);
  clearMetrics(id);
  putMetrics(id, { disk: 85, stale: true });
  await runHostAlertCheck();
  assert.equal(opens(id).length, 1, "陈旧数据不应关闭告警");
});

test("同节点多指标同时超限 → 各自独立告警", async () => {
  const id = addNode();
  putMetrics(id, { disk: 95, mem: 95 });
  await runHostAlertCheck();
  const a = opens(id);
  assert.equal(a.length, 2);
  const kinds = new Set(a.map((x) => x.metricKind));
  assert.ok(kinds.has("disk"));
  assert.ok(kinds.has("mem"));
});

test("多节点独立告警", async () => {
  const a = addNode();
  const b = addNode();
  putMetrics(a, { disk: 95 });
  putMetrics(b, { mem: 95 });
  await runHostAlertCheck();
  assert.equal(opens(a).length, 1);
  assert.equal(opens(b).length, 1);
  assert.equal(opens(a)[0].metricKind, "disk");
  assert.equal(opens(b)[0].metricKind, "mem");
});

test("outbox 记录 kind='host'、node 存在、target 为 null", async () => {
  const id = addNode();
  putMetrics(id, { disk: 95 });
  for (let i = 0; i < 3; i++) await runHostAlertCheck();
  const entries = db.select().from(schema.notificationOutbox)
    .where(eq(schema.notificationOutbox.kind, "host")).all();
  assert.ok(entries.length > 0);
  const payload = JSON.parse(entries.at(-1)!.payload);
  assert.equal(payload.kind, "host");
  assert.ok(payload.node);
  assert.equal(payload.target, null);
});
