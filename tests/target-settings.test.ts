import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import tls from "node:tls";
import { after, test, type TestContext } from "node:test";

const dir = mkdtempSync(path.join(tmpdir(), "rainprobe-target-settings-"));
const now = 1_700_000_000;
const headers = { Authorization: "Bearer settings-test", "Content-Type": "application/json" };
process.env.DATA_DIR = dir;
process.env.DATABASE_TYPE = "sqlite";
process.env.AUTH_ENABLED = "true";
process.env.ADMIN_TOKEN = "settings-test";
for (const key of Object.keys(process.env)) {
  if (key.startsWith("ALERT_")) delete process.env[key];
}

after(async () => {
  const { sqlite } = await import("@/lib/db");
  sqlite?.close();
  rmSync(dir, { recursive: true, force: true });
});

async function fixture(t: TestContext) {
  t.mock.method(Date, "now", () => now * 1000);
  const { db, schema, sqlite } = await import("@/lib/db");
  assert.ok(sqlite && path.dirname(sqlite.name) === dir);
  const { getTargetsWithStatus, getTargetById } = await import("@/lib/queries");
  const { PATCH } = await import("@/app/api/targets/[id]/route");
  const { POST } = await import("@/app/api/targets/batch/route");
  await db.delete(schema.targets);
  await db.delete(schema.showSettings);
  await db.delete(schema.notificationOutbox);
  await db.delete(schema.alertsLog);
  const [{ id }] = await db.insert(schema.targets).values({
    name: "原站点", host: "old.example.test", checkMethod: "http", createdAt: now - 3 * 86400,
  }).returning();
  const sample = { targetId: id, method: "http" };
  await db.insert(schema.probeResults).values([
    { ...sample, ts: now - 2 * 86400, ok: true, latencyMs: 30 },
    { ...sample, ts: now - 300, ok: false },
    { ...sample, ts: now, ok: true, retryCount: 1, latencyMs: 12 },
  ]);
  await db.insert(schema.sslChecks).values({ targetId: id, ts: now, valid: false, status: "expired" });
  await db.insert(schema.gfwChecks).values({ targetId: id, ts: now, verdict: "suspected_blocked" });
  await db.insert(schema.incidents).values(["down", "ssl", "gfw"].map((kind) => ({
    targetId: id, kind, summary: kind, startedAt: now - 300,
  })));
  const read = async () => (await getTargetsWithStatus())[0];
  async function patch(fields: object) {
    const response = await PATCH(new Request(`http://test/api/targets/${id}`, {
      method: "PATCH", headers, body: JSON.stringify({ ...await getTargetById(id), ...fields }),
    }), { params: Promise.resolve({ id: String(id) }) });
    assert.equal(response.status, 200);
    return read();
  }
  async function batch(action: "enable" | "disable") {
    const response = await POST(new Request("http://test/api/targets/batch", {
      method: "POST", headers, body: JSON.stringify({ action, ids: [id] }),
    }));
    assert.equal(response.status, 200);
    return read();
  }
  const closedAt = async () => (await db.select().from(schema.incidents).orderBy(schema.incidents.id))
    .map((event) => event.resolvedAt);
  return { db, schema, id, read, patch, batch, closedAt };
}

test("进行中的连接事件区分首次异常和当前探测，已结束事件不引用实时状态", async (t) => {
  const { db, schema, id, batch, read } = await fixture(t);
  const { getIncidentLists } = await import("@/lib/queries");
  const current = async (at = now) => (await getIncidentLists(at, 5)).active.find((row) => row.kind === "down");
  assert.equal((await current())?.connection?.status, "degraded");
  const probe = { targetId: id, ts: now, method: "http", ok: true };
  await db.insert(schema.probeResults).values([
    { ...probe, ok: false, error: "ETIMEDOUT" },
    { ...probe, ts: now + 3600 },
    { ...probe, nodeId: "remote" },
    { ...probe, revision: 1 },
  ]);
  const incident = await current();
  assert.equal(incident?.summary, "down");
  assert.deepEqual(incident?.connection, { status: "down", ts: now, errorKind: "timeout", httpStatus: null });
  await db.insert(schema.probeResults).values({
    ...probe, ok: false, errorKind: "http_status", error: "HTTP 503（期望 200-399）",
  });
  assert.deepEqual((await current())?.connection, { status: "down", ts: now, errorKind: "http_status", httpStatus: 503 });
  const failed = await read();
  assert.equal(failed.lastHttpStatus, 503);
  assert.equal(failed.lastErrorKind, "http_status");
  await db.insert(schema.probeResults).values(probe);
  assert.equal((await read()).lastHttpStatus, null);
  assert.equal((await current())?.connection?.status, "recovering");
  assert.equal((await current(now + 901))?.connection?.status, "stale");
  await batch("disable");
  const { active, recent } = await getIncidentLists(now, 5);
  assert.equal(active.length, 0);
  assert.deepEqual(recent.map((row) => row.connection), [null, null, null]);
});

test("服务质量默认保留目标历史，按当前配置筛选同步更新趋势、可用率和失败统计", async (t) => {
  const { db, schema, id, patch, read } = await fixture(t);
  const { GET } = await import("@/app/api/targets/[id]/probes/route");
  const query = (suffix: string, signed = true) => GET(new Request(`http://test/api/targets/${id}/probes?range=24h${suffix}`, {
    headers: signed ? headers : undefined,
  }), { params: Promise.resolve({ id: String(id) }) });
  assert.equal((await query("", false)).status, 401);
  assert.equal((await query("&scope=invalid")).status, 400);
  const { target } = await patch({ host: "new.example.test" });
  const probe = { targetId: id, method: "http", ts: now, revision: target.probeRevision, ok: false, error: "timeout PRIVATE" };
  await db.insert(schema.probeResults).values([
    { ...probe, nodeId: "remote" }, { ...probe, ts: now + 1 }, { ...probe, revision: target.probeRevision + 1 },
  ]);
  const all = await (await query("")).json();
  assert.equal(all.probeRevision, target.probeRevision);
  assert.equal(all.uptime, 50);
  assert.equal(all.quality.hasEarlierSettings, true);
  assert.deepEqual([all.quality.total, all.quality.retried, all.quality.failed], [2, 1, 1]);
  const overview = await read();
  assert.equal(overview.uptime24h, all.uptime);
  assert.equal(overview.quality24h.firstTryPct, all.quality.firstTryPct);
  assert.equal(overview.quality24h.total, all.quality.total);
  const empty = await (await query("&scope=current")).json();
  assert.equal(empty.uptime, null);
  assert.deepEqual(empty.series, []);
  assert.equal(empty.quality.total, 0);
  assert.deepEqual(empty.quality.httpFailures, []);
  await db.insert(schema.probeResults).values(probe);
  const current = await (await query("&scope=current")).json();
  assert.equal(current.uptime, 0);
  assert.equal(current.quality.hasEarlierSettings, false);
  assert.deepEqual(current.quality.failures, [{ kind: "timeout", count: 1, lastAt: now }]);
  assert.equal(current.series[0].failCount, 1);
  assert.doesNotMatch(JSON.stringify(current), /PRIVATE/);
});

test("HTTP 状态码明细与历史接口的版本、时间和本机范围一致，不返回错误原文", async (t) => {
  const { db, schema, id, patch } = await fixture(t);
  const { GET } = await import("@/app/api/targets/[id]/probes/route");
  const { target } = await patch({ expectedStatusMin: 404, expectedStatusMax: 404 });
  const probe = {
    targetId: id, method: "http", ts: now, revision: target.probeRevision, ok: false,
    errorKind: "http_status" as const, error: "HTTP 503（期望 404-404）",
  };
  await db.insert(schema.probeResults).values([
    probe,
    { ...probe, ts: now - 1, errorKind: null, error: "HTTP 429" },
    { ...probe, error: "HTTP 重定向次数超过 5 次 PRIVATE" },
    { ...probe, ok: true, errorKind: null, error: null },
    { ...probe, revision: target.probeRevision - 1, ts: now - 60, error: "HTTP 502" },
    { ...probe, revision: target.probeRevision + 1 }, { ...probe, nodeId: "remote" },
    { ...probe, ts: now + 1 }, { ...probe, ts: now - 86401 },
  ]);
  async function query(scope: string) {
    const request = new Request(`http://test/api/targets/${id}/probes?range=24h&scope=${scope}`, { headers });
    const response = await GET(request, { params: Promise.resolve({ id: String(id) }) });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.doesNotMatch(JSON.stringify(data), /PRIVATE|重定向|期望/);
    return data.quality;
  }
  const current = await query("current");
  assert.deepEqual(current.failures, [{ kind: "http_status", count: 3, lastAt: now }]);
  assert.deepEqual(current.httpFailures, [
    { status: 503, count: 1, lastAt: now },
    { status: 429, count: 1, lastAt: now - 1 },
  ]);
  const all = await query("all");
  assert.deepEqual(all.httpFailures, [...current.httpFailures, { status: 502, count: 1, lastAt: now - 60 }]);
});

test("同秒换地址后等待重新探测，保留别名和历史，结束旧事件但不发送恢复", async (t) => {
  const { db, schema, id, patch, read, closedAt } = await fixture(t);
  const { publicServices } = await import("@/lib/show-page");
  await db.insert(schema.showSettings).values({ id: 1, enabled: true, showAddresses: true });
  await db.insert(schema.showTargets).values({ targetId: id, alias: "官网", showAddress: true });
  assert.equal((await publicServices())?.[0].address, "old.example.test");

  const row = await patch({ host: "new.example.test" });
  assert.equal(row.monitoringStatus, "pending");
  assert.deepEqual([row.lastProbeTs, row.lastLatencyMs, row.sslStatus, row.gfwVerdict], [null, null, null, null]);
  assert.equal(row.uptime24h, 50);
  assert.deepEqual(await closedAt(), [now, now, now]);
  assert.deepEqual(await db.select().from(schema.alertsLog), []);
  assert.deepEqual(await db.select().from(schema.notificationOutbox), []);
  assert.equal((await db.select().from(schema.showTargets))[0].showAddress, false);
  const service = (await publicServices())?.[0];
  assert.ok(service);
  assert.deepEqual([service.alias, service.address, service.status, service.last, service.lastLatency],
    ["官网", null, "pending", null, null]);
  assert.equal(service.uptime, (2 / 3) * 100);
  assert.equal(service.days[29], 0.5);
  assert.equal(service.latencyDays?.[29]?.average, 12);

  const { PUT } = await import("@/app/api/admin/show/route");
  const publishAddress = (expectedHost: string) => PUT(new Request("http://test/api/admin/show", {
    method: "PUT", headers,
    body: JSON.stringify({ targetId: id, alias: "官网", showAddress: true, expectedHost }),
  }));
  assert.equal((await publishAddress("old.example.test")).status, 409);
  assert.equal((await publicServices())?.[0].address, null);
  assert.equal((await publishAddress("new.example.test")).status, 200);
  assert.equal((await publicServices())?.[0].address, "new.example.test");

  await db.insert(schema.probeResults).values({
    targetId: id, revision: row.target.probeRevision, ts: now, method: "http", ok: true, latencyMs: 8,
  });
  assert.equal((await read()).monitoringStatus, "up");
  assert.equal((await publicServices())?.[0].lastLatency, 8);
});

test("停用和换地址后旧探测不能重新打开事件、发送告警或关闭新事件", async (t) => {
  const { db, schema, read, batch, patch, id } = await fixture(t);
  const { currentCheckTarget, openIncident } = await import("@/lib/jobs/incidents");
  const { reconcileDownIncident } = await import("@/lib/jobs/probe");
  const { sendTargetAlert } = await import("@/lib/alerts");
  const old = (await read()).target;
  await batch("disable");
  assert.equal(await currentCheckTarget(old, "down"), undefined);
  assert.equal(await openIncident(old, "down", "已停用", now), undefined);
  await batch("enable");
  const current = (await patch({ host: "new.example.test" })).target;
  for (const kind of ["down", "ssl", "gfw"] as const) {
    assert.equal(await currentCheckTarget(old, kind), undefined);
    assert.equal(await openIncident(old, kind, "旧探测", now), undefined);
  }
  const result = await sendTargetAlert(old, "down", {
    title: "旧告警", body: "已变更", dedupKey: "down:open:1", dedupWindowSec: 60,
    event: { kind: "down", action: "open", incidentId: 1 },
    feishu: { eventName: "连接超时", durationSec: 0, detail: "已变更" },
  });
  assert.equal(result.decision.reason, "target_changed");
  const fresh = await openIncident(current, "down", "新站点连接失败", now);
  assert.ok(fresh);
  await db.insert(schema.probeResults).values({
    targetId: id, method: "http", revision: old.probeRevision, ok: true, ts: now,
  });
  await reconcileDownIncident(old);
  const active = (await db.select().from(schema.incidents)).filter((r) => r.resolvedAt === null);
  assert.deepEqual(active.map((r) => r.id), [fresh.id]);
  assert.deepEqual(await db.select().from(schema.notificationOutbox), []);
});

test("旧编辑页不能覆盖已保存的告警设置或撤销批量停用，旧客户端仍可省略编辑版本", async (t) => {
  const { patch, batch, id, read } = await fixture(t);
  const { PATCH } = await import("@/app/api/targets/[id]/route");
  const { saveTargetSettings } = await import("@/lib/target-settings");
  const { validateTargetInput } = await import("@/lib/validate");
  const submit = (fields: object) => PATCH(new Request(`http://test/api/targets/${id}`, {
    method: "PATCH", headers, body: JSON.stringify(fields),
  }), { params: Promise.resolve({ id: String(id) }) });
  const original = (await read()).target;
  const changed = (await patch({ alertDownEnabled: false })).target;
  assert.equal(changed.settingsRevision, original.settingsRevision + 1);
  assert.equal(original.probeRevision, changed.probeRevision);
  assert.equal((await submit({ ...original, name: "覆盖旧配置" })).status, 409);
  // 即使另一个请求在本次读取后才完成保存，SQL 更新也必须拒绝旧版本。
  const parsed = validateTargetInput(original);
  assert.ok(parsed.ok);
  assert.equal(await saveTargetSettings(original, parsed.value), false);
  assert.deepEqual((await read()).target, changed);
  const disabled = (await batch("disable")).target;
  assert.equal((await submit({ ...changed, name: "误启用" })).status, 409);
  assert.deepEqual((await read()).target, disabled);
  assert.equal((await submit({ ...disabled, settingsRevision: undefined, name: "兼容更新" })).status, 200);
  assert.equal((await read()).target.name, "兼容更新");
});

test("过期详情页不能探测或删除已换地址的目标，停用时手动检查不写入监控历史", async (t) => {
  const { db, schema, id, patch, read } = await fixture(t);
  const { POST } = await import("@/app/api/targets/[id]/check/route");
  const { DELETE } = await import("@/app/api/targets/[id]/route");
  const ctx = { params: Promise.resolve({ id: String(id) }) };
  const url = `http://test/api/targets/${id}`;
  const check = (query: string) => POST(new Request(`${url}/check?${query}`, { method: "POST", headers }), ctx);
  const remove = (query: string) => DELETE(new Request(`${url}?${query}`, { method: "DELETE", headers }), ctx);
  const requests = t.mock.method(https, "request", () => { throw new Error("timeout"); });
  const previous = (await read()).target;
  const { target } = await patch({ host: "new.example.test", enabled: false });
  const stale = `settingsRevision=${previous.settingsRevision}`;
  assert.equal((await check(stale)).status, 409);
  assert.equal((await remove(stale)).status, 409);
  for (const invalid of ["settingsRevision=", "settingsRevision=-1", "settingsRevision=0&settingsRevision=1"]) {
    assert.equal((await check(invalid)).status, 400);
    assert.equal((await remove(invalid)).status, 400);
  }
  assert.equal(requests.mock.callCount(), 0);
  assert.deepEqual((await read()).target, target);
  const query = `settingsRevision=${target.settingsRevision}`;
  const before = await db.select().from(schema.probeResults);
  assert.equal((await check(query)).status, 200);
  assert.equal(requests.mock.callCount(), 1);
  assert.deepEqual(await db.select().from(schema.probeResults), before);
  assert.deepEqual(await db.select().from(schema.notificationOutbox), []);
  assert.equal((await remove(query)).status, 200);
  assert.equal((await remove(query)).status, 404);
});

test("在途探测的重试或超时设置已变更时不接纳旧结果，保留当前历史及事件", async (t) => {
  const { read, patch, closedAt } = await fixture(t);
  const { currentCheckTarget } = await import("@/lib/jobs/incidents");
  for (const fields of [{ timeoutMs: 8000 }, { retries: 2 }]) {
    const before = (await read()).target;
    const after = await patch(fields);
    assert.equal(after.target.probeRevision, before.probeRevision);
    assert.equal(after.lastProbeTs, now);
    assert.equal(await currentCheckTarget(before, "down"), undefined);
    assert.deepEqual(await currentCheckTarget(before, "ssl"), after.target);
    assert.deepEqual(await currentCheckTarget(after.target, "down"), after.target);
    assert.deepEqual(await closedAt(), [null, null, null]);
  }
});

test("HTTP 路径只重置可用性，单独重开证书监控不影响其他检查", async (t) => {
  const { db, schema, id, patch, closedAt } = await fixture(t);
  const changed = await patch({ httpPath: "/ready" });
  assert.deepEqual([changed.monitoringStatus, changed.sslStatus, changed.gfwVerdict],
    ["pending", "expired", "suspected_blocked"]);
  assert.deepEqual(await closedAt(), [now, null, null]);
  await db.insert(schema.probeResults).values({
    targetId: id, revision: changed.target.probeRevision, ts: now, method: "http", ok: true, latencyMs: 7,
  });
  await patch({ sslMonitor: false });
  const reopened = await patch({ sslMonitor: true });
  assert.deepEqual([reopened.lastLatencyMs, reopened.sslStatus, reopened.gfwVerdict], [7, null, "suspected_blocked"]);
  assert.deepEqual(await closedAt(), [now, now, null]);
});

test("新地址在下一轮快速扫描中重新检查证书，不沿用旧站点结果", async (t) => {
  const { db, schema, patch, read } = await fixture(t);
  const { runSslCycle } = await import("@/lib/jobs/ssl");
  const { target } = await patch({ host: "new.example.test", alertsEnabled: false });
  t.mock.method(tls, "connect", () => { throw new Error("timeout"); });
  await runSslCycle(true);
  assert.equal((await read()).sslStatus, "connection_error");
  const checks = await db.select().from(schema.sslChecks).orderBy(schema.sslChecks.id);
  assert.deepEqual(checks.map((row) => row.revision), [0, target.sslRevision]);
  assert.deepEqual(await db.select().from(schema.notificationOutbox), []);
});

test("首个渠道投递时事件已恢复，停止发送其余故障通知，旧事件也不能再次入队", async (t) => {
  const { db, schema, read } = await fixture(t);
  const { resolveIncident } = await import("@/lib/jobs/incidents");
  const { sendTargetAlert } = await import("@/lib/alerts");
  const { target } = await read();
  const [incident] = await db.select().from(schema.incidents).orderBy(schema.incidents.id);
  const webhook = "https://hook.example.invalid/alert";
  process.env.ALERT_WEBHOOK_URL = webhook;
  process.env.ALERT_FEISHU_WEBHOOK_URL = "https://feishu.example.invalid/notify";
  t.after(() => {
    delete process.env.ALERT_WEBHOOK_URL;
    delete process.env.ALERT_FEISHU_WEBHOOK_URL;
  });
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
    urls.push(String(url));
    await resolveIncident(incident.id, now);
    return Response.json({ code: 0 });
  });
  const send = () => sendTargetAlert(target, "down", {
    title: "连接异常", body: "timeout", dedupKey: `down:open:${incident.id}`, dedupWindowSec: 0,
    event: { kind: "down", action: "open", incidentId: incident.id },
    feishu: { eventName: "连接超时", durationSec: 300, detail: "timeout" },
  });
  const first = await send();
  assert.deepEqual(first.deliveries.map((item) => item.channel), ["webhook"]);
  assert.equal((await send()).decision.allowed, false);
  assert.deepEqual(urls, [webhook]);
  assert.equal((await db.select().from(schema.notificationOutbox)).length, 1);
  assert.deepEqual((await db.select().from(schema.alertsLog)).map((item) => item.channel), ["webhook"]);
});

for (const recoveredAgain of [false, true]) {
  test(`首个渠道发送恢复时同秒复发${recoveredAgain ? "并再次恢复" : ""}，其余渠道不再收到旧恢复`, async (t) => {
    const { db, schema, read } = await fixture(t);
    const { openIncident, resolveIncident } = await import("@/lib/jobs/incidents");
    const { sendTargetAlert } = await import("@/lib/alerts");
    const { target } = await read();
    const [incident] = await db.select().from(schema.incidents).orderBy(schema.incidents.id);
    assert.ok(await resolveIncident(incident.id, now));
    const webhook = "https://hook.example.invalid/alert";
    process.env.ALERT_WEBHOOK_URL = webhook;
    process.env.ALERT_FEISHU_WEBHOOK_URL = "https://feishu.example.invalid/notify";
    t.after(() => {
      delete process.env.ALERT_WEBHOOK_URL;
      delete process.env.ALERT_FEISHU_WEBHOOK_URL;
    });
    const urls: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
      urls.push(String(url));
      if (urls.length === 1) {
        const next = await openIncident(target, "down", "再次异常", now);
        assert.ok(next);
        if (recoveredAgain) assert.ok(await resolveIncident(next.id, now));
      }
      return Response.json({ code: 0 });
    });
    const send = () => sendTargetAlert(target, "down", {
      title: "恢复", body: "已连通", dedupKey: `down:resolved:${incident.id}`, dedupWindowSec: 0,
      event: { kind: "down", action: "resolved", incidentId: incident.id },
      feishu: { eventName: "已恢复", durationSec: 300, detail: "已连通" },
    });
    const first = await send();
    assert.deepEqual(first.deliveries.map((item) => [item.channel, item.status]), [["webhook", "sent"]]);
    assert.equal((await send()).decision.reason, "target_changed");
    assert.deepEqual(urls, [webhook]);
    const history = await db.select().from(schema.notificationOutbox);
    assert.deepEqual(history.map((row) => [row.action, row.incidentId]), [["resolved", incident.id]]);
  });
}

test("升级前事件已经关闭时不再发出持续故障通知", async (t) => {
  const { db, schema, read } = await fixture(t);
  const { resolveIncident } = await import("@/lib/jobs/incidents");
  const { escalateSustainedIncident } = await import("@/lib/jobs/escalation");
  const { target } = await read();
  const [incident] = await db.select().from(schema.incidents).orderBy(schema.incidents.id);
  const when = now + 3600;
  const result = await escalateSustainedIncident(target, "down", incident, when, async () => {
    await resolveIncident(incident.id, when);
    return "旧故障";
  });
  assert.equal(result.level, 0);
  assert.deepEqual(await db.select().from(schema.notificationOutbox), []);
});

test("生成明细期间修改升级设置时使用最新阶梯，不发旧等级", async (t) => {
  const { db, schema, patch, read } = await fixture(t);
  const { escalateSustainedIncident } = await import("@/lib/jobs/escalation");
  const [incident] = await db.select().from(schema.incidents).orderBy(schema.incidents.id);
  const when = now + 3600;
  for (const change of [{ alertEscalationEnabled: false }, { alertEscalationSteps: "120" }]) {
    const { target } = await patch({ alertEscalationEnabled: true, alertEscalationSteps: "30" });
    const result = await escalateSustainedIncident(target, "down", incident, when, async () => {
      await patch(change);
      return "故障仍在持续";
    });
    assert.equal(result.level, 0);
  }
  assert.deepEqual(await db.select().from(schema.notificationOutbox), []);

  // 首告结束前下调阶梯时，本轮直接发送当前最高等级。
  const previous = (await read()).target;
  await patch({ alertEscalationSteps: "15,30" });
  const result = await escalateSustainedIncident(previous, "down", incident, when);
  assert.deepEqual(result, { level: 2, stepsMin: [15, 30] });
  const notifications = await db.select().from(schema.notificationOutbox);
  assert.deepEqual(notifications.map((n) => n.dedupKey), [`down:escalate:${incident.id}:L2`]);
});

test("同秒交错探测时，旧成功不能关闭新故障，旧失败不能重开已恢复事件", async (t) => {
  const { db, schema, id, read } = await fixture(t);
  const { openIncident, resolveIncident, findOpenIncident } = await import("@/lib/jobs/incidents");
  const { target } = await read();
  const [event] = await db.select().from(schema.incidents).orderBy(schema.incidents.id);
  const sample = async (ok: boolean) => {
    const [row] = await db.insert(schema.probeResults)
      .values({ targetId: id, method: "http", ts: now, ok }).returning({ id: schema.probeResults.id });
    return row.id;
  };
  const earlySuccess = await sample(true);
  const failure = await sample(false);
  assert.equal(await resolveIncident(event.id, now, { target, probeId: earlySuccess }), false);
  assert.equal((await findOpenIncident(target, "down", failure))?.id, event.id);
  const lateSuccess = await sample(true);
  assert.equal(await resolveIncident(event.id, now, { target, probeId: lateSuccess }), true);
  assert.equal(await openIncident(target, "down", "旧失败", now, failure), undefined);
  assert.equal(await findOpenIncident(target, "down"), undefined);
});

test("判定恢复时阈值已上调，旧判断不能提前关闭事件或发送恢复", async (t) => {
  const { db, schema, id, patch, read, closedAt } = await fixture(t);
  const { reconcileDownIncident } = await import("@/lib/jobs/probe");
  const previous = (await read()).target;
  const clean = { targetId: id, method: "http", ts: now, ok: true };
  await db.insert(schema.probeResults).values(clean);
  const { target } = await patch({ recoveryThreshold: 3 });
  await reconcileDownIncident(previous);
  await reconcileDownIncident(target);
  assert.deepEqual(await closedAt(), [null, null, null]);
  assert.deepEqual(await db.select().from(schema.notificationOutbox), []);

  await db.insert(schema.probeResults).values([clean, clean]);
  await reconcileDownIncident(target);
  assert.deepEqual(await closedAt(), [now, null, null]);
  const notifications = await db.select().from(schema.notificationOutbox);
  assert.deepEqual(notifications.map((n) => n.action), ["resolved"]);
  assert.match(notifications[0].body, /连续 3 次/);
});

test("名称、告警策略或重复启用保留实时状态，停用再启用才重新采样", async (t) => {
  const { patch, batch, closedAt } = await fixture(t);
  const renamed = await patch({ name: "新名称", recoveryThreshold: 3, alertSslEnabled: false });
  assert.equal(renamed.target.name, "新名称");
  assert.deepEqual([renamed.monitoringStatus, renamed.sslStatus, renamed.gfwVerdict],
    ["degraded", "expired", "suspected_blocked"]);
  assert.deepEqual(await batch("enable"), renamed);
  assert.deepEqual(await closedAt(), [null, null, null]);
  await batch("disable");
  const enabled = await batch("enable");
  assert.deepEqual([enabled.monitoringStatus, enabled.sslStatus, enabled.gfwVerdict], ["pending", null, null]);
  assert.equal(enabled.uptime24h, 50);
  assert.deepEqual(await batch("enable"), enabled);
});
