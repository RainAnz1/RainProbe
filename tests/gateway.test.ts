import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import { buildFeishuPayload } from "../src/feishu.js";
import { createGatewayServer } from "../src/server.js";
import type { GatewayConfig } from "../src/types.js";

const NOW = 1_700_000_000;
const SHARED_SECRET = "server-ssl-shared-secret-at-least-32-bytes";

function config(overrides: Partial<GatewayConfig> = {}): GatewayConfig {
  return {
    host: "127.0.0.1",
    port: 3000,
    timeZone: "Asia/Shanghai",
    serverSslWebhookSecret: SHARED_SECRET,
    webhookMaxClockSkewSeconds: 300,
    feishuWebhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/test-token",
    feishuTimeoutMs: 10_000,
    ...overrides,
  };
}

function signedHeaders(rawBody: string, timestamp = NOW, secret = SHARED_SECRET) {
  const signature = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");
  return {
    "Content-Type": "application/json",
    "X-Server-SSL-Timestamp": String(timestamp),
    "X-Server-SSL-Signature": `sha256=${signature}`,
  };
}

async function startGateway(
  t: TestContext,
  fetchImpl: typeof fetch,
  overrides: Partial<GatewayConfig> = {},
): Promise<string> {
  const server = createGatewayServer(config(overrides), { fetchImpl, nowSeconds: () => NOW });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

test("有效的 server-ssl 告警会转发为飞书卡片", async (t) => {
  let forwardedBody: Record<string, unknown> | undefined;
  const feishuFetch: typeof fetch = async (_input, init) => {
    forwardedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ code: 0, msg: "success" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  const baseUrl = await startGateway(t, feishuFetch);
  const rawBody = JSON.stringify({ title: "服务器异常", body: "example.com 探测失败", ts: NOW });

  const response = await fetch(`${baseUrl}/api/v1/alerts/server-ssl`, {
    method: "POST",
    headers: signedHeaders(rawBody),
    body: rawBody,
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(forwardedBody?.msg_type, "interactive");
  assert.equal((forwardedBody?.card as { header: { title: { content: string } } }).header.title.content, "服务器异常");
});

test("错误签名被拒绝且不会请求飞书", async (t) => {
  let calls = 0;
  const feishuFetch: typeof fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({ code: 0 }));
  };
  const baseUrl = await startGateway(t, feishuFetch);
  const rawBody = JSON.stringify({ title: "异常", body: "详情", ts: NOW });

  const response = await fetch(`${baseUrl}/api/v1/alerts/server-ssl`, {
    method: "POST",
    headers: signedHeaders(rawBody, NOW, "wrong-secret"),
    body: rawBody,
  });

  assert.equal(response.status, 401);
  assert.equal(calls, 0);
});

test("超过允许时钟偏差的请求被拒绝", async (t) => {
  const feishuFetch: typeof fetch = async () => new Response(JSON.stringify({ code: 0 }));
  const baseUrl = await startGateway(t, feishuFetch);
  const oldTimestamp = NOW - 301;
  const rawBody = JSON.stringify({ title: "异常", body: "详情", ts: oldTimestamp });

  const response = await fetch(`${baseUrl}/api/v1/alerts/server-ssl`, {
    method: "POST",
    headers: signedHeaders(rawBody, oldTimestamp),
    body: rawBody,
  });

  assert.equal(response.status, 401);
  assert.match(String((await response.json() as { error: string }).error), /过期/);
});

test("载荷时间戳必须与签名头一致", async (t) => {
  const feishuFetch: typeof fetch = async () => new Response(JSON.stringify({ code: 0 }));
  const baseUrl = await startGateway(t, feishuFetch);
  const rawBody = JSON.stringify({ title: "异常", body: "详情", ts: NOW - 1 });

  const response = await fetch(`${baseUrl}/api/v1/alerts/server-ssl`, {
    method: "POST",
    headers: signedHeaders(rawBody),
    body: rawBody,
  });

  assert.equal(response.status, 400);
});

test("飞书业务失败向 server-ssl 返回 502 以触发上游重试", async (t) => {
  const feishuFetch: typeof fetch = async () => new Response(
    JSON.stringify({ code: 19021, msg: "signature verification failed" }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
  const baseUrl = await startGateway(t, feishuFetch);
  const rawBody = JSON.stringify({ title: "异常", body: "详情", ts: NOW });

  const response = await fetch(`${baseUrl}/api/v1/alerts/server-ssl`, {
    method: "POST",
    headers: signedHeaders(rawBody),
    body: rawBody,
  });

  assert.equal(response.status, 502);
  assert.equal((await response.json() as { error: string }).error, "feishu_delivery_failed");
});

test("启用飞书签名后按官方格式生成 timestamp 和 sign", () => {
  const alert = { title: "测试", body: "正文", ts: NOW };
  const feishuSecret = "feishu-signing-secret";
  const payload = buildFeishuPayload(alert, config({ feishuSecret }), NOW);
  const expected = createHmac("sha256", `${NOW}\n${feishuSecret}`)
    .update("")
    .digest("base64");

  assert.equal(payload.timestamp, String(NOW));
  assert.equal(payload.sign, expected);
});

test("健康检查无需告警签名", async (t) => {
  const feishuFetch: typeof fetch = async () => new Response(JSON.stringify({ code: 0 }));
  const baseUrl = await startGateway(t, feishuFetch);
  const [live, ready] = await Promise.all([
    fetch(`${baseUrl}/health/live`),
    fetch(`${baseUrl}/health/ready`),
  ]);
  assert.equal(live.status, 200);
  assert.equal(ready.status, 200);
});

