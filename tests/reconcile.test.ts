import assert from "node:assert/strict";
import { before, test } from "node:test";
import http from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";

// 必须在动态导入 db 模块之前设置 DATA_DIR（模块初始化时读取一次）
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "server-ssl-reconcile-"));

type DbModule = typeof import("@/lib/db");
type ProbeModule = typeof import("@/lib/jobs/probe");

let db: DbModule["db"];
let schema: DbModule["schema"];
let reconcileDownIncidents: ProbeModule["reconcileDownIncidents"];
let statusFromRecentProbes: typeof import("@/lib/queries")["statusFromRecentProbes"];

before(async () => {
  const dbMod = await import("@/lib/db");
  db = dbMod.db;
  schema = dbMod.schema;
  reconcileDownIncidents = (await import("@/lib/jobs/probe")).reconcileDownIncidents;
  statusFromRecentProbes = (await import("@/lib/queries")).statusFromRecentProbes;
});

function insertTarget(enabled: boolean, name: string, recoveryThreshold = 1): number {
  const now = Math.floor(Date.now() / 1000);
  const r = db
    .insert(schema.targets)
    .values({
      name,
      host: "example.com",
      port: 443,
      kind: "domain",
      groupName: "",
      checkMethod: "tcp",
      recoveryThreshold,
      enabled,
      sslMonitor: true,
      createdAt: now,
    })
    .run();
  return Number(r.lastInsertRowid);
}

function insertProbe(targetId: number, ts: number, ok: boolean): void {
  db.insert(schema.probeResults)
    .values({
      targetId,
      ts,
      method: "tcp",
      ok,
      latencyMs: ok ? 10 : null,
      error: ok ? null : "timeout",
    })
    .run();
}

function openIncidents(targetId: number) {
  return db.select().from(schema.incidents).where(eq(schema.incidents.targetId, targetId)).all();
}

test("宕机事件：开启一次、不重复开启、恢复后关闭", async () => {
  const now = Math.floor(Date.now() / 1000);
  const id = insertTarget(true, "down-up");
  insertProbe(id, now - 30, false);
  insertProbe(id, now - 20, false);
  insertProbe(id, now - 10, false);

  await reconcileDownIncidents();
  await reconcileDownIncidents(); // 事件已存在，不应重复开启

  const afterDown = openIncidents(id);
  assert.equal(afterDown.length, 1);
  assert.equal(afterDown[0].kind, "down");
  assert.equal(afterDown[0].resolvedAt, null);

  insertProbe(id, now, true);
  await reconcileDownIncidents();

  const afterUp = openIncidents(id);
  assert.equal(afterUp.length, 1);
  assert.ok(afterUp[0].resolvedAt !== null);
});

test("两次失败不触发宕机（阈值为连续 3 次）", async () => {
  const now = Math.floor(Date.now() / 1000);
  const id = insertTarget(true, "two-fails");
  insertProbe(id, now - 20, false);
  insertProbe(id, now - 10, false);

  await reconcileDownIncidents();

  assert.equal(openIncidents(id).length, 0);
});

test("宕机事件达到目标连续成功阈值后才恢复", async () => {
  const now = Math.floor(Date.now() / 1000);
  const id = insertTarget(true, "recovery-threshold", 3);
  insertProbe(id, now - 30, false);
  insertProbe(id, now - 20, false);
  insertProbe(id, now - 10, false);
  await reconcileDownIncidents();

  insertProbe(id, now, true);
  await reconcileDownIncidents();
  assert.equal(openIncidents(id)[0].resolvedAt, null);

  insertProbe(id, now + 1, true);
  await reconcileDownIncidents();
  assert.equal(openIncidents(id)[0].resolvedAt, null);

  insertProbe(id, now + 2, true);
  await reconcileDownIncidents();
  assert.ok(openIncidents(id)[0].resolvedAt !== null);
});

test("状态在恢复阈值满足前显示为不稳定", () => {
  assert.equal(statusFromRecentProbes([{ ok: true }, { ok: false }], 3, true), "degraded");
  assert.equal(statusFromRecentProbes([{ ok: true }, { ok: true }, { ok: true }], 3, true), "up");
  assert.equal(statusFromRecentProbes([{ ok: false }], 3, true), "down");
});

test("已停用目标不参与事件判定", async () => {
  const now = Math.floor(Date.now() / 1000);
  const id = insertTarget(false, "disabled");
  insertProbe(id, now - 30, false);
  insertProbe(id, now - 20, false);
  insertProbe(id, now - 10, false);

  await reconcileDownIncidents();

  assert.equal(openIncidents(id).length, 0);
});

test("维护窗口继续生成故障事件，但不会发送告警", async () => {
  const now = Math.floor(Date.now() / 1000);
  const id = insertTarget(true, "maintenance");
  db.update(schema.targets)
    .set({ maintenanceUntil: now + 3600 })
    .where(eq(schema.targets.id, id))
    .run();
  insertProbe(id, now - 30, false);
  insertProbe(id, now - 20, false);
  insertProbe(id, now - 10, false);
  process.env.ALERT_WEBHOOK_URL = "http://127.0.0.1:9/hook";
  const before = db.select().from(schema.alertsLog).all().length;
  try {
    await reconcileDownIncidents();
    assert.equal(openIncidents(id).length, 1, "维护期间仍应保留真实故障事件");
    assert.equal(db.select().from(schema.alertsLog).all().length, before, "维护期间不应发送通知");

    db.update(schema.targets)
      .set({ maintenanceUntil: now - 1 })
      .where(eq(schema.targets.id, id))
      .run();
    await reconcileDownIncidents();
    assert.ok(db.select().from(schema.alertsLog).all().length > before, "维护结束后仍在持续的故障应发送通知");
  } finally {
    delete process.env.ALERT_WEBHOOK_URL;
    db.update(schema.targets)
      .set({ enabled: false })
      .where(eq(schema.targets.id, id))
      .run();
    db.delete(schema.alertsLog).run();
  }
});

test("告警重试：发送失败后按事件重试，成功后静默", async () => {
  const now = Math.floor(Date.now() / 1000);
  const id = insertTarget(true, "alert-retry");
  insertProbe(id, now - 30, false);
  insertProbe(id, now - 20, false);
  insertProbe(id, now - 10, false);

  // 不可达端口：发送失败
  process.env.ALERT_WEBHOOK_URL = "http://127.0.0.1:9/hook";
  await reconcileDownIncidents();
  let logs = db.select().from(schema.alertsLog).all();
  assert.ok(logs.length >= 1, "失败应有发送记录");
  assert.ok(logs.every((l) => !l.ok));
  const key = logs[0].dedupKey;

  await reconcileDownIncidents();
  logs = db.select().from(schema.alertsLog).all();
  assert.equal(logs.length, 1, "退避时间内不应立即重试");
  db.update(schema.alertsLog)
    .set({ nextRetryAt: now - 1 })
    .where(eq(schema.alertsLog.dedupKey, key))
    .run();
  await reconcileDownIncidents();
  logs = db.select().from(schema.alertsLog).all();
  assert.ok(logs.length >= 2, "退避结束后应自动重试");
  assert.ok(logs.every((l) => l.dedupKey === key), "同一事件的去重键应稳定");

  // 本地起一个真实 HTTP 服务模拟成功渠道
  const server = http.createServer((_req, res) => {
    res.statusCode = 200;
    res.end("ok");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = (server.address() as { port: number }).port;
    process.env.ALERT_WEBHOOK_URL = `http://127.0.0.1:${port}/hook`;
    db.update(schema.alertsLog)
      .set({ nextRetryAt: now - 1 })
      .where(eq(schema.alertsLog.dedupKey, key))
      .run();
    await reconcileDownIncidents();
    logs = db.select().from(schema.alertsLog).all();
    assert.ok(logs.some((l) => l.ok), "应有成功发送记录");
    const countAfterSuccess = logs.length;

    await reconcileDownIncidents();
    logs = db.select().from(schema.alertsLog).all();
    assert.equal(logs.length, countAfterSuccess, "成功后同一事件应静默");
  } finally {
    server.close();
    delete process.env.ALERT_WEBHOOK_URL;
  }
});

test("只上报主机指标的节点不能用陈旧探测数据阻塞宕机事件", async () => {
  const now = Math.floor(Date.now() / 1000);
  const id = insertTarget(true, "stale-node-block");

  // 两个节点的 last_seen_at 都是新鲜的：metrics-only 节点靠上报主机指标刷新心跳，
  // 但它的探测数据已经是两小时前的成功记录。修复前这些陈旧成功会让 isDown 恒为 false。
  db.insert(schema.probeNodes)
    .values([
      {
        id: "prober-fresh",
        name: "探测节点",
        tokenHash: "hash-prober",
        lastSeenAt: now,
        registeredAt: now,
      },
      {
        id: "metrics-only",
        name: "只报主机指标的节点",
        tokenHash: "hash-metrics",
        lastSeenAt: now,
        registeredAt: now,
      },
    ])
    .run();

  try {
    for (const ts of [now - 30, now - 20, now - 10]) {
      db.insert(schema.probeResults)
        .values({ targetId: id, nodeId: "prober-fresh", ts, method: "tcp", ok: false, error: "timeout" })
        .run();
    }
    for (const ts of [now - 7220, now - 7210, now - 7200]) {
      db.insert(schema.probeResults)
        .values({ targetId: id, nodeId: "metrics-only", ts, method: "tcp", ok: true, latencyMs: 10 })
        .run();
    }

    await reconcileDownIncidents();

    const open = openIncidents(id);
    assert.equal(open.length, 1, "陈旧的成功记录不应阻止宕机事件开启");
    assert.equal(open[0].resolvedAt, null);
  } finally {
    db.update(schema.targets).set({ enabled: false }).where(eq(schema.targets.id, id)).run();
    db.delete(schema.probeNodes).where(eq(schema.probeNodes.id, "prober-fresh")).run();
    db.delete(schema.probeNodes).where(eq(schema.probeNodes.id, "metrics-only")).run();
  }
});
