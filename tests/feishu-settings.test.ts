import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { EventEmitter } from "node:events";
import tls from "node:tls";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";

const dataDir = mkdtempSync(path.join(tmpdir(), "server-ssl-feishu-settings-"));
// 全量 SSL 复查只能访问测试库和用例指定的通知渠道。
process.env.DATABASE_TYPE = "sqlite";
process.env.DATA_DIR = dataDir;
for (const key of Object.keys(process.env)) if (key.startsWith("ALERT_")) delete process.env[key];
process.env.AUTH_ENABLED = "true";
const adminToken = "admin-token-for-feishu-settings-tests";
process.env.ADMIN_TOKEN = adminToken;
process.env.ALERT_FEISHU_WEBHOOK_URL = "https://legacy.example.invalid/feishu";
process.env.ALERT_FEISHU_SECRET = "legacy-secret-fixture";

const baseUrl = "http://localhost";
const settingsPath = "/api/admin/alerts/feishu";
const url = "https://open.feishu.cn/open-apis/bot/v2/hook/panel-token-fixture";
const secret = "signing-secret-fixture";

after(() => rmSync(dataDir, { recursive: true, force: true }));

function request(endpoint: string, method: string, body?: unknown, asAdmin = true) {
  return new Request(baseUrl + endpoint, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(asAdmin ? { Authorization: `Bearer ${adminToken}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test("清除面板机器人或无签名保存时需要确认，不依赖页面打开时的签名状态", async () => {
  const { feishuChangePrompt, feishuClearFeedback } = await import("@/components/FeishuSettingsForm");
  assert.match(feishuChangePrompt("clear", secret) ?? "", /环境变量.*其他群.*停止发送/);
  assert.match(feishuChangePrompt("save", "   ") ?? "", /无签名.*拒绝/);
  assert.equal(feishuChangePrompt("save", secret), null);
  assert.match(feishuChangePrompt("save", "") ?? "", /不会沿用已有密钥/);
  assert.equal(feishuClearFeedback({ source: "panel", ready: true }).error, true);
});

test("面板接口检查授权，拒绝飞书群机器人以外的地址", async () => {
  const { GET, PUT, DELETE } = await import("@/app/api/admin/alerts/feishu/route");
  assert.equal((await GET(request(settingsPath, "GET", undefined, false))).status, 401);
  assert.equal((await PUT(request(settingsPath, "PUT", { url }, false))).status, 401);
  assert.equal((await DELETE(request(settingsPath, "DELETE", undefined, false))).status, 401);

  for (const invalid of [
    "http://open.feishu.cn/open-apis/bot/v2/hook/fake",
    "https://open.feishu.cn.example.invalid/open-apis/bot/v2/hook/fake",
    `${url}?destination=localhost`,
    "http://127.0.0.1/admin",
  ]) {
    assert.equal((await PUT(request(settingsPath, "PUT", { url: invalid }))).status, 400);
  }
});

test("保存后测试发送使用面板凭据，接口只返回状态，清除后回退到环境变量", async (t) => {
  const { GET, PUT, DELETE } = await import("@/app/api/admin/alerts/feishu/route");
  const { POST: testAlert } = await import("@/app/api/admin/alerts/route");
  const saved = await PUT(request(settingsPath, "PUT", { url, secret }));
  assert.equal(saved.status, 200);
  assert.equal(saved.headers.get("Cache-Control"), "no-store");
  for (const response of [saved, await GET(request(settingsPath, "GET"))]) {
    const body = await response.text();
    assert.equal(JSON.parse(body).source, "panel");
    assert.equal(JSON.parse(body).signed, true);
    assert.ok(!body.includes("panel-token-fixture"));
    assert.ok(!body.includes(secret));
  }
  if (process.platform !== "win32") {
    assert.equal(statSync(path.join(dataDir, "feishu-settings.json")).mode & 0o777, 0o600);
  }

  const fetchMock = t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(input, url);
    assert.equal(init?.redirect, "error");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.msg_type, "interactive");
    assert.equal(body.sign, createHmac("sha256", `${body.timestamp}\n${secret}`).update("").digest("base64"));
    return Response.json({ code: 0 });
  });
  const notification = await testAlert(request("/api/admin/alerts", "POST", { channel: "feishu" }));
  assert.equal(notification.status, 200);
  assert.equal(fetchMock.mock.callCount(), 1);

  const cleared = await DELETE(request(settingsPath, "DELETE"));
  assert.equal(cleared.status, 200);
  const status = await cleared.json();
  assert.equal(status.source, "environment");
  assert.equal(status.ready, true);
  const { feishuClearFeedback } = await import("@/components/FeishuSettingsForm");
  assert.match(feishuClearFeedback(status).message, /环境变量.*核对接收群/);
});

test("清除后区分环境地址无效与未配置机器人，不提示已切换到可用的群", async (t) => {
  const { PUT, DELETE } = await import("@/app/api/admin/alerts/feishu/route");
  const { feishuClearFeedback } = await import("@/components/FeishuSettingsForm");
  const original = process.env.ALERT_FEISHU_WEBHOOK_URL;
  t.after(() => {
    if (original === undefined) delete process.env.ALERT_FEISHU_WEBHOOK_URL;
    else process.env.ALERT_FEISHU_WEBHOOK_URL = original;
  });
  for (const value of ["invalid", ""]) {
    process.env.ALERT_FEISHU_WEBHOOK_URL = value;
    assert.equal((await PUT(request(settingsPath, "PUT", { url, secret }))).status, 200);
    const cleared = await DELETE(request(settingsPath, "DELETE"));
    assert.equal(cleared.status, 200);
    const status = await cleared.json();
    assert.equal(status.ready, false);
    const feedback = feishuClearFeedback(status);
    if (value) {
      assert.equal(feedback.error, true);
      assert.match(feedback.message, /环境变量.*无效.*无法发送/);
    } else {
      assert.match(feedback.message, /未配置.*停止发送/);
    }
  }
});

test("SSL 首检异常后在快速轮询中恢复并发送一次飞书恢复通知", async (t) => {
  let now = Date.parse("2026-11-20T07:20:30Z");
  t.mock.method(Date, "now", () => now);
  const { PUT } = await import("@/app/api/admin/alerts/feishu/route");
  const { POST } = await import("@/app/api/targets/route");
  const { runSslCycle } = await import("@/lib/jobs/ssl");
  const { db, schema } = await import("@/lib/db");

  // 一个接受连接但无法完成 TLS 握手的服务，确保首检快速得到证书错误。
  const server = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");

  const saved = await PUT(request(settingsPath, "PUT", { url }));
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).signed, false);
  const created = await POST(request("/api/targets", "POST", {
    name: "证书测试目标",
    host: "127.0.0.1",
    port: address.port,
    sslMonitor: true,
  }));
  assert.equal(created.status, 201);
  const { id } = await created.json();
  t.after(async () => { await db.delete(schema.targets).where(eq(schema.targets.id, id)); });

  const messages: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (input === url) messages.push(String(init?.body));
    return Response.json({ code: 0 });
  });
  await runSslCycle(true);

  assert.equal(messages.length, 1);
  const card = JSON.parse(messages[0]).card;
  assert.equal(card.header.title.content, "【告警】 · 证书测试目标 TLS 连接失败");
  const lines = card.elements[3].text.content.split("\n");
  assert.equal(lines[0], `域名 / IP：127.0.0.1:${address.port}`);
  assert.equal(lines[1], "持续时间：0 秒");
  assert.match(lines[2], /^起始时间：.*（北京时间）$/);
  assert.match(lines[3], /^快照时间：.*（北京时间）$/);
  assert.match(card.elements[0].text.content, /TLS 连接失败/);
  assert.match(card.elements[1].text.content, /处理建议：.*HTTPS 服务、TLS 端口监听/);
  const checks = await db.select().from(schema.sslChecks);
  assert.equal(checks.length, 1);
  assert.equal(checks[0].targetId, id);
  assert.equal(checks[0].status, "connection_error");

  let remainingDays = 90;
  t.mock.method(tls, "connect", () => {
    const socket = Object.assign(new EventEmitter(), {
      setTimeout() {},
      destroy() {},
      authorized: true,
      getPeerCertificate: () => ({
        raw: Buffer.from("certificate-fixture"),
        valid_from: new Date(now - 86_400_000).toUTCString(),
        valid_to: new Date(now + remainingDays * 86_400_000).toUTCString(),
        subject: { CN: "127.0.0.1" },
        subjectaltname: "IP Address:127.0.0.1",
        issuer: { CN: "Test CA" },
      }),
    });
    queueMicrotask(() => socket.emit("secureConnect"));
    return socket;
  });
  now += 5 * 60_000;
  await runSslCycle(true);
  await runSslCycle(true);
  assert.equal(messages.length, 2);
  const recovery = JSON.parse(messages[1]).card;
  assert.equal(recovery.header.title.content, "【恢复】 · 证书测试目标 TLS 连接失败告警已恢复");
  assert.equal(recovery.header.template, "green");
  assert.match(recovery.elements[2].text.content, /持续时间：5 分钟/);
  assert.match(recovery.elements[0].text.content, /证书检查通过/);
  const [incident] = await db.select().from(schema.incidents);
  assert.equal(incident.resolvedAt, now / 1000);

  remainingDays = 14;
  await runSslCycle();
  assert.equal(JSON.parse(messages[2]).card.header.title.content, "【告警】 · 证书测试目标 证书 14 天内到期");
  now += 2 * 3600_000;
  remainingDays = 90;
  await runSslCycle(true);
  await runSslCycle(true);
  assert.equal(messages.length, 4);
  const renewed = JSON.parse(messages[3]).card;
  assert.equal(renewed.header.title.content, "【恢复】 · 证书测试目标 证书临期告警已恢复");
  assert.match(renewed.elements[2].text.content, /持续时间：2 小时/);

  // 续签后又切回旧证书，同一档位的新事件不能被前一次告警吞掉。
  remainingDays = 14;
  now += 5 * 60_000;
  await runSslCycle();
  await runSslCycle(true);
  assert.equal(messages.length, 5);
  assert.equal(JSON.parse(messages[4]).card.header.title.content, "【告警】 · 证书测试目标 证书 14 天内到期");
  const outbox = schema.notificationOutbox;
  const rows = await db.select().from(outbox).where(eq(outbox.targetId, id)).orderBy(outbox.id);
  assert.equal(rows.length, 5);
  assert.notEqual(rows[2].incidentId, rows[4].incidentId);
  for (const row of [rows[2], rows[4]]) {
    assert.equal(row.dedupKey, `ssl:${id}:d14:incident:${row.incidentId}`);
    assert.equal(JSON.parse(row.payload).id, row.dedupKey);
  }
});

test("SSL 升级沿用活动事件旧键，恢复后同类故障独立告警并保留十天提醒", async (t) => {
  let now = Date.parse("2026-11-21T07:20:30Z");
  t.mock.method(Date, "now", () => now);
  t.mock.method(tls, "connect", () => { throw new Error("timeout"); });
  const { db, schema } = await import("@/lib/db");
  const { sendTargetAlert } = await import("@/lib/alerts");
  const { resolveIncident } = await import("@/lib/jobs/incidents");
  const { runSslCycle } = await import("@/lib/jobs/ssl");
  const [target] = await db.insert(schema.targets)
    .values({ name: "旧版证书监控", host: "legacy.example.invalid", createdAt: now / 1000 }).returning();
  t.after(async () => { await db.delete(schema.targets).where(eq(schema.targets.id, target.id)); });
  const [incident] = await db.insert(schema.incidents)
    .values({ targetId: target.id, kind: "ssl", summary: "TLS 连接失败", startedAt: now / 1000 }).returning();
  const legacyKey = `ssl:${target.id}:status:connection_error`;
  let feishuCount = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    if (input === url || input === process.env.ALERT_FEISHU_WEBHOOK_URL) feishuCount++;
    return Response.json({ code: 0 });
  });
  await sendTargetAlert(target, "ssl", {
    title: "TLS 连接失败", body: "timeout", dedupKey: legacyKey, dedupWindowSec: 10 * 86_400,
    event: { kind: "ssl", action: "open", incidentId: incident.id },
    feishu: { eventName: "TLS 连接失败", durationSec: 0, detail: "timeout" },
  });
  await runSslCycle(true);
  assert.equal(feishuCount, 1, "升级后首次复查不重复投递");

  now += 5 * 60_000;
  await resolveIncident(incident.id, now / 1000);
  now += 5 * 60_000;
  await runSslCycle();
  await runSslCycle(true);
  assert.equal(feishuCount, 2, "再次发生的 TLS 故障只投递一次");
  now += 10 * 86_400_000;
  await runSslCycle(true);
  assert.equal(feishuCount, 3, "同一故障满十天再次提醒");
  const outbox = schema.notificationOutbox;
  const rows = await db.select().from(outbox).where(eq(outbox.targetId, target.id)).orderBy(outbox.id);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].dedupKey, legacyKey);
  assert.notEqual(rows[1].incidentId, incident.id);
  assert.equal(rows[1].dedupKey, `${legacyKey}:incident:${rows[1].incidentId}`);
  assert.equal(rows[2].dedupKey, rows[1].dedupKey);
});
