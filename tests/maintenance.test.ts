import assert from "node:assert/strict";
import { before, test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";

// 必须在动态导入 db 模块之前设置 DATA_DIR（模块初始化时读取一次）
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "server-ssl-maint-"));

type DbModule = typeof import("@/lib/db");
type MaintenanceModule = typeof import("@/lib/jobs/maintenance");

let db: DbModule["db"];
let schema: DbModule["schema"];
let runMaintenance: MaintenanceModule["runMaintenance"];

const DAY = 86_400;

before(async () => {
  const dbMod = await import("@/lib/db");
  db = dbMod.db;
  schema = dbMod.schema;
  runMaintenance = (await import("@/lib/jobs/maintenance")).runMaintenance;
});

async function insertTarget(): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const [row] = await db
    .insert(schema.targets)
    .values({
      name: "t",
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
  return row.id;
}

test("runMaintenance: 清理过期数据，保留未恢复事件与近期数据", async () => {
  const now = Math.floor(Date.now() / 1000);
  const targetId = await insertTarget();

  await db.insert(schema.probeResults)
    .values([
      { targetId, ts: now, method: "tcp", ok: true, latencyMs: 10, error: null },
      { targetId, ts: now - 31 * DAY, method: "tcp", ok: true, latencyMs: 12, error: null },
    ]);
  await db.insert(schema.incidents)
    .values([
      {
        targetId,
        kind: "down",
        summary: "old resolved",
        startedAt: now - 100 * DAY,
        resolvedAt: now - 99 * DAY,
      },
      {
        targetId,
        kind: "down",
        summary: "old but open",
        startedAt: now - 100 * DAY,
        resolvedAt: null,
      },
    ]);
  await db.insert(schema.securityAuditLog)
    .values([
      { ts: now, eventType: "login_success", ok: true, clientIp: "127.0.0.1" },
      { ts: now - 181 * DAY, eventType: "login_failure", ok: false, clientIp: "127.0.0.1" },
    ]);

  await runMaintenance();

  const probes = await db
    .select()
    .from(schema.probeResults)
    .where(eq(schema.probeResults.targetId, targetId));
  assert.equal(probes.length, 1);

  const incidents = await db
    .select()
    .from(schema.incidents)
    .where(eq(schema.incidents.targetId, targetId));
  // 已恢复的过期事件被清理，未恢复的保留
  assert.equal(incidents.length, 1);
  assert.equal(incidents[0].resolvedAt, null);
  assert.equal((await db.select().from(schema.securityAuditLog)).length, 1);
});

test("runMaintenance: 停用 30 天未上报的远程节点，保留内置节点和近期节点", async () => {
  const now = Math.floor(Date.now() / 1000);

  await db.insert(schema.probeNodes)
    .values([
      {
        id: "stale",
        name: "长期离线",
        tokenHash: "h1",
        isBuiltin: false,
        enabled: true,
        lastSeenAt: now - 31 * DAY,
        registeredAt: now - 60 * DAY,
      },
      {
        id: "never-seen",
        name: "注册后从未上报",
        tokenHash: "h2",
        isBuiltin: false,
        enabled: true,
        lastSeenAt: null,
        registeredAt: now - 60 * DAY,
      },
      {
        id: "fresh-register",
        name: "刚注册尚未上报",
        tokenHash: "h3",
        isBuiltin: false,
        enabled: true,
        lastSeenAt: null,
        registeredAt: now - DAY,
      },
      {
        id: "active",
        name: "在线节点",
        tokenHash: "h4",
        isBuiltin: false,
        enabled: true,
        lastSeenAt: now - 60,
        registeredAt: now - 60 * DAY,
      },
      {
        id: "builtin-stale",
        name: "内置节点",
        tokenHash: "h5",
        isBuiltin: true,
        enabled: true,
        lastSeenAt: now - 90 * DAY,
        registeredAt: now - 90 * DAY,
      },
    ]);

  await runMaintenance();

  const byId = new Map(
    (await db.select().from(schema.probeNodes)).map((n) => [n.id, n.enabled]),
  );
  assert.equal(byId.get("stale"), false);
  assert.equal(byId.get("never-seen"), false);
  // 刚注册的节点还没来得及上报，不应被立刻停用
  assert.equal(byId.get("fresh-register"), true);
  assert.equal(byId.get("active"), true);
  // 内置节点永不自动停用
  assert.equal(byId.get("builtin-stale"), true);
});

test("runMaintenance: 主机指标只保留 14 天", async () => {
  const now = Math.floor(Date.now() / 1000);

  await db.insert(schema.hostMetrics)
    .values([
      { nodeId: "__local__", ts: now, platform: "linux", cpuPct: 12.5 },
      { nodeId: "__local__", ts: now - 15 * DAY, platform: "linux", cpuPct: 20 },
    ]);

  await runMaintenance();

  const rows = await db.select().from(schema.hostMetrics);
  assert.equal(rows.length, 1, "超过 14 天的主机指标应被清理");
  assert.equal(rows[0].ts, now);
});

test("runMaintenance: 已恢复的 90 天前 host_alerts 被清理，未恢复的保留", async () => {
  const now = Math.floor(Date.now() / 1000);

  await db.insert(schema.hostAlerts)
    .values([
      {
        nodeId: "__local__", metricKind: "disk", threshold: 90,
        currentValue: 95, consecutiveCount: 5,
        startedAt: now - 100 * DAY, resolvedAt: now - 99 * DAY,
        summary: "old resolved",
      },
      {
        nodeId: "__local__", metricKind: "mem", threshold: 90,
        currentValue: 92, consecutiveCount: 3,
        startedAt: now - 100 * DAY, resolvedAt: null,
        summary: "old but open",
      },
      {
        nodeId: "__local__", metricKind: "load", threshold: 8,
        currentValue: 9, consecutiveCount: 5,
        startedAt: now - 10 * DAY, resolvedAt: now - 9 * DAY,
        summary: "recent resolved",
      },
    ]);

  await runMaintenance();

  const rows = await db.select().from(schema.hostAlerts);
  assert.equal(rows.length, 2, "已恢复的 90 天前 host_alert 应被清理");
  const kinds = new Set(rows.map((r) => r.metricKind));
  assert.ok(kinds.has("mem"), "未恢复的应保留");
  assert.ok(kinds.has("load"), "近期已恢复的应保留");
});
