import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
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

test("新目标经 SSL 首检识别证书异常并发送飞书告警", async (t) => {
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
  await runSslCycle(true);

  assert.equal(messages.length, 1);
  const card = JSON.parse(messages[0]).card;
  assert.equal(card.header.title.content, "【告警】 · 证书测试目标 TLS 连接失败");
  const lines = card.elements[0].text.content.split("\n");
  assert.equal(lines[0], `域名 / IP：127.0.0.1:${address.port}`);
  assert.equal(lines[1], "持续时间：0 秒");
  assert.match(lines[2], /^快照时间：.*（北京时间）$/);
  assert.match(lines[3], /^明细：TLS 连接失败.*HTTPS 服务、TLS 端口监听/);
  const checks = await db.select().from(schema.sslChecks);
  assert.equal(checks.length, 1);
  assert.equal(checks[0].targetId, id);
  assert.equal(checks[0].status, "connection_error");
});
