import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { EventEmitter } from "node:events";
import tls from "node:tls";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const dataDir = mkdtempSync(path.join(tmpdir(), "server-ssl-feishu-settings-"));
process.env.DATA_DIR = dataDir;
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
  assert.equal((await cleared.json()).source, "environment");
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
});
