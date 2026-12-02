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
let reconcileDownIncident: ProbeModule["reconcileDownIncident"];
let statusFromRecentProbes: typeof import("@/lib/queries")["statusFromRecentProbes"];

before(async () => {
  const dbMod = await import("@/lib/db");
  db = dbMod.db;
  schema = dbMod.schema;
  reconcileDownIncident = (await import("@/lib/jobs/probe")).reconcileDownIncident;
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

function insertProbe(targetId: number, ts: number, ok: boolean, retryCount = 0): void {
  db.insert(schema.probeResults)
    .values({
      targetId,
      ts,
      method: "tcp",
      ok,
      retryCount,
      latencyMs: ok ? 10 : null,
      error: ok ? null : "timeout",
    })
    .run();
}

async function reconcile(targetId: number) {
  const target = db.select().from(schema.targets).where(eq(schema.targets.id, targetId)).get()!;
  await reconcileDownIncident(target);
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

  await reconcile(id);
  await reconcile(id); // 事件已存在，不应重复开启

  const afterDown = openIncidents(id);
  assert.equal(afterDown.length, 1);
  assert.equal(afterDown[0].kind, "down");
  assert.equal(afterDown[0].resolvedAt, null);

  insertProbe(id, now, true);
  await reconcile(id);

  const afterUp = openIncidents(id);
  assert.equal(afterUp.length, 1);
  assert.ok(afterUp[0].resolvedAt !== null);
});

test("飞书群内同一事件从首次超时、持续升级到恢复可关联", async (t) => {
  const now = Math.floor(Date.now() / 1000);
  t.mock.method(Date, "now", () => now * 1000);
  const id = insertTarget(true, "first-timeout");
  insertProbe(id, now - 10, true);
  insertProbe(id, now, false);
  const url = "https://open.feishu.cn/open-apis/bot/v2/hook/fake";
  const deliveries: string[] = [];
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    assert.equal(input, url);
    deliveries.push(String(init?.body));
    return Response.json({ code: 0 });
  };
  process.env.ALERT_PANEL_URL = "https://panel.example.test/";
  process.env.ALERT_FEISHU_WEBHOOK_URL = url;
  try {
    await reconcile(id);
    await reconcile(id);
    assert.equal(openIncidents(id).length, 1);
    assert.equal(deliveries.length, 1);
    const card = JSON.parse(deliveries[0]).card;
    assert.equal(card.header.title.content, "【告警】 · first-timeout 连接超时");
    const lines = card.elements[3].text.content.split("\n");
    assert.equal(lines[0], "域名 / IP：example.com:443");
    assert.match(lines[1], /^持续时间：\d+ 秒$/);
    assert.match(lines[2], /^起始时间：.*（北京时间）$/);
    assert.match(lines[3], /^快照时间：.*（北京时间）$/);
    assert.match(card.elements[0].text.content, /TCP.*失败/);
    assert.match(card.elements[1].text.content, /处理建议：检查/);
    assert.equal(card.header.template, "red");
    assert.equal(card.elements[4].actions[0].url, `https://panel.example.test/targets/${id}`);
    assert.match(card.elements.at(-1).elements[0].content, /事件 #\d+/);

    const [incident] = openIncidents(id);
    db.update(schema.incidents).set({ startedAt: now - 3660 })
      .where(eq(schema.incidents.id, incident.id)).run();
    await reconcile(id);
    assert.equal(deliveries.length, 2);
    const escalation = JSON.parse(deliveries[1]).card;
    assert.match(escalation.header.title.content, /【升级】.*第 1 级.*1 小时 1 分钟/);
    assert.equal(escalation.elements.at(-1).elements[0].content, card.elements.at(-1).elements[0].content);
    insertProbe(id, now, true);
    await reconcile(id);

    assert.equal(deliveries.length, 3);
    const recovery = JSON.parse(deliveries[2]).card;
    assert.equal(recovery.elements.at(-1).elements[0].content, card.elements.at(-1).elements[0].content);
    assert.equal(recovery.header.title.content, "【恢复】 · first-timeout 连接超时告警已恢复");
    assert.equal(recovery.header.template, "green");
    assert.match(recovery.elements[2].text.content, /持续时间：1 小时 1 分钟/);
    await reconcile(id);
    assert.equal(deliveries.length, 3, "同一个事件只发送一条恢复卡片");
  } finally {
    globalThis.fetch = oldFetch;
    delete process.env.ALERT_PANEL_URL;
    delete process.env.ALERT_FEISHU_WEBHOOK_URL;
    db.delete(schema.targets).where(eq(schema.targets.id, id)).run();
    db.delete(schema.alertsLog).run();
  }
});

test("宕机事件达到目标连续成功阈值后才恢复", async () => {
  const now = Math.floor(Date.now() / 1000);
  const id = insertTarget(true, "recovery-threshold", 3);
  insertProbe(id, now - 30, false);
  insertProbe(id, now - 20, false);
  insertProbe(id, now - 10, false);
  await reconcile(id);

  insertProbe(id, now, true);
  await reconcile(id);
  assert.equal(openIncidents(id)[0].resolvedAt, null);

  insertProbe(id, now + 1, true);
  await reconcile(id);
  assert.equal(openIncidents(id)[0].resolvedAt, null);

  insertProbe(id, now + 2, true);
  await reconcile(id);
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

  await reconcile(id);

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
    await reconcile(id);
    assert.equal(openIncidents(id).length, 1, "维护期间仍应保留真实故障事件");
    assert.equal(db.select().from(schema.alertsLog).all().length, before, "维护期间不应发送通知");

    db.update(schema.targets)
      .set({ maintenanceUntil: now - 1 })
      .where(eq(schema.targets.id, id))
      .run();
    await reconcile(id);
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
  await reconcile(id);
  let logs = db.select().from(schema.alertsLog).all();
  assert.ok(logs.length >= 1, "失败应有发送记录");
  assert.ok(logs.every((l) => !l.ok));
  const key = logs[0].dedupKey;

  await reconcile(id);
  logs = db.select().from(schema.alertsLog).all();
  assert.equal(logs.length, 1, "退避时间内不应立即重试");
  db.update(schema.alertsLog)
    .set({ nextRetryAt: now - 1 })
    .where(eq(schema.alertsLog.dedupKey, key))
    .run();
  await reconcile(id);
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
    await reconcile(id);
    logs = db.select().from(schema.alertsLog).all();
    assert.ok(logs.some((l) => l.ok), "应有成功发送记录");
    const countAfterSuccess = logs.length;

    await reconcile(id);
    logs = db.select().from(schema.alertsLog).all();
    assert.equal(logs.length, countAfterSuccess, "成功后同一事件应静默");
  } finally {
    server.close();
    delete process.env.ALERT_WEBHOOK_URL;
  }
});

test("重试后成功报连接不稳定，首次无重试成功后恢复", async () => {
  const now = Math.floor(Date.now() / 1000);
  const id = insertTarget(true, "retry-unstable");
  insertProbe(id, now - 1, true, 1);
  await reconcile(id);
  const [incident] = openIncidents(id);
  assert.equal(incident.resolvedAt, null);
  assert.match(incident.summary, /重试/);
  assert.equal(statusFromRecentProbes([{ ok: true, retryCount: 1 }]), "degraded");

  insertProbe(id, now, true);
  await reconcile(id);
  assert.notEqual(openIncidents(id)[0].resolvedAt, null);
});

test("历史远程探测不会覆盖本机的告警结果", async () => {
  const now = Math.floor(Date.now() / 1000);
  const id = insertTarget(true, "local-only");
  insertProbe(id, now - 1, false);
  db.insert(schema.probeResults)
    .values({ targetId: id, nodeId: "former-agent", ts: now, method: "tcp", ok: true, latencyMs: 10 })
    .run();

  await reconcile(id);
  assert.equal(openIncidents(id).length, 1);
});
