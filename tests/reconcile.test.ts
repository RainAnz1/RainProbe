import assert from "node:assert/strict";
import { before, test } from "node:test";
import { EventEmitter } from "node:events";
import http from "node:http";
import net from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";

// 必须在动态导入 db 模块之前设置 DATA_DIR（模块初始化时读取一次）
process.env.DATABASE_TYPE = "sqlite";
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "server-ssl-reconcile-"));
process.env.AUTH_ENABLED = "false";
for (const key of Object.keys(process.env)) if (key.startsWith("ALERT_")) delete process.env[key];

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

test("晚到的成功探测不重发较新的故障，补齐连续成功次数时当轮恢复", async (t) => {
  const { probeTarget } = await import("@/lib/jobs/probe");
  let now = 1_800_000_000;
  t.mock.method(Date, "now", () => now * 1000);
  const id = insertTarget(true, "overlap", 2);
  const target = db.select().from(schema.targets).where(eq(schema.targets.id, id)).get()!;
  const socket = Object.assign(new EventEmitter(), { setTimeout() {}, destroy() {} });
  t.mock.method(net, "connect", () => socket);
  process.env.ALERT_FEISHU_WEBHOOK_URL = "https://feishu.example.invalid/hook";
  t.after(() => { delete process.env.ALERT_FEISHU_WEBHOOK_URL; });
  const first = probeTarget(target);
  const messages: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: RequestInfo | URL, init?: RequestInit) => {
    messages.push(String(init?.body));
    if (messages.length === 1) {
      // 较新的故障通知仍在发送，发送记录尚未写入。
      socket.emit("connect");
      await first;
    }
    return Response.json({ code: 0 });
  });
  now++;
  insertProbe(id, now, false);
  await reconcile(id);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /【告警】/);

  now++;
  const late = probeTarget(target);
  now++;
  insertProbe(id, now, true);
  await reconcile(id);
  assert.equal(openIncidents(id)[0].resolvedAt, null);
  socket.emit("connect");
  await late;
  assert.equal(openIncidents(id)[0].resolvedAt, now);
  assert.equal(messages.length, 2);
  assert.match(messages[1], /【恢复】/);
});

test("ICMP 异常和恢复均不把独立证书端口作为探测对象", async (t) => {
  let now = 1_800_000_000;
  t.mock.method(Date, "now", () => now * 1000);
  const id = insertTarget(true, "ICMP");
  await db.update(schema.targets).set({ checkMethod: "icmp", alertEscalationSteps: "1" })
    .where(eq(schema.targets.id, id));
  const cards: string[] = [];
  process.env.ALERT_FEISHU_WEBHOOK_URL = "https://feishu.example.invalid/hook";
  t.after(() => { delete process.env.ALERT_FEISHU_WEBHOOK_URL; });
  t.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    cards.push(String(init?.body));
    return Response.json({ code: 0 });
  });
  for (const ok of [false, false, true]) {
    await db.insert(schema.probeResults).values({ targetId: id, ts: now, method: "icmp", ok, error: ok ? null : "timeout" });
    await reconcile(id);
    now += 60;
  }
  const rows = await db.select().from(schema.notificationOutbox)
    .where(eq(schema.notificationOutbox.targetId, id)).orderBy(schema.notificationOutbox.id);
  assert.deepEqual(rows.map((row) => row.action), ["open", "escalate", "resolved"]);
  assert.match(rows[0].title, /ICMP 探测失败/);
  assert.equal(cards.length, 3);
  for (const text of [...cards, ...rows.map((row) => row.body)]) {
    assert.match(text, /ICMP/);
    assert.doesNotMatch(text, /example\.com:443|服务恢复可用/);
  }
});

test("HTTP 首告区分 4xx 和 5xx，升级用最新异常，恢复标题标明首次异常", async (t) => {
  let now = 1_800_000_000;
  t.mock.method(Date, "now", () => now * 1000);
  process.env.ALERT_FEISHU_WEBHOOK_URL = "https://feishu.example.invalid/notify";
  t.after(() => { delete process.env.ALERT_FEISHU_WEBHOOK_URL; });
  const messages: string[] = [];
  t.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    messages.push(String(init?.body));
    return Response.json({ code: 0 });
  });
  for (const [first, next] of [[404, 502], [502, 404]]) {
    messages.length = 0;
    const id = insertTarget(true, "站点");
    await db.update(schema.targets).set({
      checkMethod: "http", httpMethod: "HEAD", expectedStatusMax: 299, retries: 2, alertEscalationSteps: "1",
    }).where(eq(schema.targets.id, id));
    const failure = (code: number) => `HTTP ${code}（期望 200-299）（已重试 2 次）`;
    for (const code of [first, next, null]) {
      await db.insert(schema.probeResults).values({
        targetId: id, ts: now, method: "http", ok: code === null, retryCount: code === null ? 0 : 2,
        error: code === null ? null : failure(code), errorKind: code === null ? null : "http_status",
      });
      await reconcile(id);
      now += 60;
    }
    const [incident] = openIncidents(id);
    assert.equal(incident.summary, failure(first));
    const label = first === 404 ? "HTTP 404 · 4xx" : "HTTP 502 · 5xx";
    assert.equal(messages.length, 3);
    const [opened, , resolved] = messages.map((raw) => JSON.parse(raw).card);
    assert.equal(opened.header.title.content, `【告警】 · 站点 ${label}`);
    assert.equal(messages[0].split(`HTTP ${first}`).length, 2);
    assert.match(opened.elements[0].text.content, /HEAD.*200-299.*已重试 2 次/);
    assert.match(opened.elements[1].text.content, first === 404 ? /路径.*路由/ : /上游服务/);
    assert.match(messages[1], next === 502 ? /5xx.*HTTP 502/ : /4xx.*HTTP 404/);
    assert.equal(resolved.header.title.content, `【恢复】 · 站点 探测已恢复（首次异常 ${label}）`);
    const rows = await db.select().from(schema.notificationOutbox)
      .where(eq(schema.notificationOutbox.targetId, id)).orderBy(schema.notificationOutbox.id);
    assert.deepEqual(rows.map((row) => row.dedupKey), [
      `down:open:${incident.id}`, `down:escalate:${incident.id}:L1`, `down:resolved:${incident.id}`,
    ]);
    assert.ok(rows[0].title.includes(label) && rows[2].title.includes(label));
    assert.ok(rows[0].body.includes(failure(first)));
    assert.ok(rows[1].body.includes(failure(next)));
  }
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

test("宕机事件达到目标连续成功阈值后才恢复，时间超前的样本不提前计入", async (t) => {
  const now = Math.floor(Date.now() / 1000);
  let clock = now;
  t.mock.method(Date, "now", () => clock * 1000);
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
  assert.equal(openIncidents(id)[0].resolvedAt, null);
  clock = now + 2;
  await reconcile(id);
  assert.ok(openIncidents(id)[0].resolvedAt !== null);
});

test("跨秒超时计入升级明细的失败次数，耗时超过一级阈值的首轮也不立即升级", async (t) => {
  let now = 1_800_000_000;
  t.mock.method(Date, "now", () => now * 1000);
  const id = insertTarget(true, "slow-first-probe");
  db.update(schema.targets).set({ alertEscalationSteps: "1" }).where(eq(schema.targets.id, id)).run();
  insertProbe(id, now - 75, false);
  await reconcile(id);
  assert.equal(openIncidents(id)[0].startedAt, now - 75);
  const messages = () => db.select().from(schema.notificationOutbox)
    .where(eq(schema.notificationOutbox.targetId, id)).orderBy(schema.notificationOutbox.id).all();
  assert.deepEqual(messages().map((row) => row.action), ["open"]);
  now += 60;
  insertProbe(id, now - 3, false);
  await reconcile(id);
  assert.deepEqual(messages().map((row) => row.action), ["open", "escalate"]);
  assert.match(messages()[1].body, /事件期间探测失败 2 次/);
});

test("状态在恢复阈值满足前显示为不稳定", () => {
  assert.equal(statusFromRecentProbes([{ ok: true }, { ok: false }], 3, true), "degraded");
  assert.equal(statusFromRecentProbes([{ ok: true }, { ok: true }, { ok: true }], 3, true), "up");
  assert.equal(statusFromRecentProbes([{ ok: false }], 3, true), "down");
});

test("当前状态区分重试后连通、连续恢复、阈值调整和采样过期", async () => {
  const { probeSnapshot } = await import("@/lib/queries");
  const now = 1_800_000_000;
  const options = { now, intervalMinutes: 2, recoveryThreshold: 3, hasOpenDownIncident: true };
  const clean = { ts: now, ok: true };
  const retried = { ts: now - 30, ok: true, retryCount: 1 };
  const samples = [clean, { ...clean, ts: now - 10 }, retried, { ...clean, ts: now - 40 }];
  assert.deepEqual(probeSnapshot(samples, options), {
    status: "degraded", monitoringStatus: "recovering", recoveryCount: 2,
  });
  assert.deepEqual(probeSnapshot([retried, ...samples.slice(3)], options), {
    status: "degraded", monitoringStatus: "degraded", recoveryCount: null,
  });
  assert.equal(probeSnapshot([], options).monitoringStatus, "pending");
  assert.equal(probeSnapshot(samples, { ...options, hasOpenDownIncident: false }).monitoringStatus, "up");
  assert.deepEqual(probeSnapshot(samples, { ...options, recoveryThreshold: 1 }), {
    status: "up", monitoringStatus: "recovering", recoveryCount: 1,
  });
  assert.equal(probeSnapshot(samples, { ...options, now: now + 360 }).monitoringStatus, "recovering");
  assert.deepEqual(probeSnapshot(samples, { ...options, now: now + 361 }), {
    status: "degraded", monitoringStatus: "stale", recoveryCount: null,
  });
});

test("总览仅按当前本机结果分类，停用和过期单列，不改变未关闭事件", async (t) => {
  const { getTargetsWithStatus, summarize } = await import("@/lib/queries");
  const now = 1_800_000_000;
  t.mock.method(Date, "now", () => now * 1000);
  const ids = ["up", "down", "degraded", "recovering", "stale", "disabled", "pending"]
    .map((name) => insertTarget(name !== "disabled", name, 3));
  const [up, down, degraded, recovering, stale, disabled] = ids;
  insertProbe(up, now - 601, false);
  insertProbe(up, now, true);
  insertProbe(up, now + 1, false);
  insertProbe(down, now, false);
  insertProbe(degraded, now, true, 1);
  insertProbe(recovering, now, false);
  insertProbe(recovering, now, true); // 同秒后插入的探测优先。
  insertProbe(stale, now - 901, true);
  insertProbe(disabled, now, false);
  await db.insert(schema.incidents).values([
    { targetId: recovering, kind: "down", summary: "timeout", startedAt: now - 300 },
    { targetId: stale, kind: "down", summary: "timeout", startedAt: now - 1200 },
  ]);
  await db.update(schema.targets).set({ sslMonitor: false }).where(eq(schema.targets.id, up));
  await db.insert(schema.sslChecks).values([up, disabled, down].map((targetId) => ({
    targetId, ts: now, daysLeft: 5, valid: true, status: "valid" as const,
  })));
  const rows = (await getTargetsWithStatus(now, 5)).filter((r) => ids.includes(r.target.id));
  assert.deepEqual(summarize(rows), {
    total: 7, up: 1, down: 1, degraded: 1, recovering: 1, stale: 1, disabled: 1,
    pending: 1, sslExpiring: 1, gfwSuspected: 0,
  });
  for (const row of rows) assert.equal(row.monitoringStatus, row.target.name);
  assert.equal(rows.find((r) => r.target.id === up)?.uptime24h, 50);
  assert.equal(rows.find((r) => r.target.id === down)?.lastErrorKind, "timeout");
  assert.equal(rows.find((r) => r.target.id === disabled)?.status, "down");
  assert.equal(rows.find((r) => r.target.id === recovering)?.recoveryCount, 1);
  assert.equal(openIncidents(stale)[0].resolvedAt, null);

  const { GET } = await import("@/app/api/targets/[id]/probes/route");
  const response = await GET(new Request(`http://test/api/targets/${up}/probes?range=24h`), {
    params: Promise.resolve({ id: String(up) }),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).uptime, 50, "详情图表也要排除将来的样本");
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
