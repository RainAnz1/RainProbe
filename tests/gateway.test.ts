import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { parseAlertmanagerWebhook } from "../src/alertmanager.js";
import { buildFeishuPayload } from "../src/feishu.js";
import { parseGrafanaWebhook } from "../src/grafana.js";
import { SqliteDeliveryHistoryStore, type DeliveryHistoryStore } from "../src/history.js";
import { SqliteIdempotencyStore } from "../src/idempotency.js";
import { TokenBucketRateLimiter } from "../src/rate-limit.js";
import { createGatewayServer } from "../src/server.js";
import { parseSentryWebhook } from "../src/sentry.js";
import type { GatewayConfig } from "../src/types.js";

const NOW = 1_700_000_000;
const SHARED_SECRET = "server-ssl-shared-secret-at-least-32-bytes";
const GENERIC_SECRET = "generic-alert-shared-secret-at-least-32-bytes";
const ADMIN_TOKEN = "delivery-history-admin-token-at-least-32-bytes";
const METRICS_TOKEN = "prometheus-metrics-token-at-least-32-bytes";
const TEST_TOKEN = "test-delivery-admin-token-at-least-32-bytes";

function config(overrides: Partial<GatewayConfig> = {}): GatewayConfig {
  return {
    host: "127.0.0.1",
    port: 3000,
    timeZone: "Asia/Shanghai",
    dataDir: "./data",
    shutdownDrainMs: 1_000,
    shutdownGraceMs: 10_000,
    serverSslWebhookSecret: SHARED_SECRET,
    webhookMaxClockSkewSeconds: 300,
    idempotencyTtlSeconds: 86_400,
    idempotencyMaxEntries: 10_000,
    alertmanagerDedupSeconds: 300,
    grafanaDedupSeconds: 300,
    sentryDedupSeconds: 300,
    historyRetentionSeconds: 30 * 86_400,
    historyMaxEntries: 10_000,
    testDeliveryCooldownSeconds: 30,
    rateLimitRequestsPerMinute: 0,
    rateLimitMaxSources: 1_000,
    feishuWebhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/test-token",
    feishuRoutes: new Map(),
    genericSources: new Map(),
    feishuTimeoutMs: 10_000,
    feishuCircuitFailureThreshold: 5,
    feishuCircuitCooldownSeconds: 60,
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

function genericSignedHeaders(rawBody: string, timestamp = NOW, secret = GENERIC_SECRET) {
  const signature = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");
  return {
    "Content-Type": "application/json",
    "X-Alert-Timestamp": String(timestamp),
    "X-Alert-Signature": `sha256=${signature}`,
  };
}

function grafanaSignedHeaders(rawBody: string, timestamp = NOW, secret = GENERIC_SECRET) {
  const signature = createHmac("sha256", secret)
    .update(`${timestamp}:${rawBody}`)
    .digest("hex");
  return {
    "Content-Type": "application/json",
    "X-Grafana-Alerting-Signature-Timestamp": String(timestamp),
    "X-Grafana-Alerting-Signature": signature,
  };
}

function sentrySignedHeaders(rawBody: string, resource: string, secret = GENERIC_SECRET) {
  const signature = createHmac("sha256", secret).update(rawBody).digest("hex");
  return {
    "Content-Type": "application/json",
    "Sentry-Hook-Signature": signature,
    "Sentry-Hook-Resource": resource,
  };
}

async function startGateway(
  t: TestContext,
  fetchImpl: typeof fetch,
  overrides: Partial<GatewayConfig> = {},
  deliveryHistoryStore?: DeliveryHistoryStore,
  isReady?: () => boolean,
  nowSeconds: () => number = () => NOW,
): Promise<string> {
  const server = createGatewayServer(config(overrides), {
    fetchImpl,
    nowSeconds,
    ...(deliveryHistoryStore ? { deliveryHistoryStore } : {}),
    ...(isReady ? { isReady } : {}),
  });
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
  assert.equal((await response.json() as { ok: boolean }).ok, true);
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
  const alert = { source: "server-ssl", severity: "critical" as const, title: "测试", body: "正文", ts: NOW };
  const feishuSecret = "feishu-signing-secret";
  const payload = buildFeishuPayload(alert, config({ feishuSecret }), NOW);
  const expected = createHmac("sha256", `${NOW}\n${feishuSecret}`)
    .update("")
    .digest("base64");

  assert.equal(payload.timestamp, String(NOW));
  assert.equal(payload.sign, expected);
});

test("通用告警接口支持来源、级别和飞书卡片颜色", async (t) => {
  let forwardedBody: Record<string, unknown> | undefined;
  const feishuFetch: typeof fetch = async (_input, init) => {
    forwardedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ code: 0 }), {
      headers: { "Content-Type": "application/json" },
    });
  };
  const baseUrl = await startGateway(t, feishuFetch, { genericWebhookSecret: GENERIC_SECRET });
  const rawBody = JSON.stringify({
    id: "disk-alert-001",
    source: "node-agent",
    severity: "warning",
    title: "磁盘空间不足",
    body: "/data 使用率达到 90%",
    ts: NOW,
  });

  const response = await fetch(`${baseUrl}/api/v1/alerts`, {
    method: "POST",
    headers: genericSignedHeaders(rawBody),
    body: rawBody,
  });

  assert.equal(response.status, 200);
  assert.equal((await response.json() as { duplicate: boolean }).duplicate, false);
  const card = forwardedBody?.card as { header: { template: string }; elements: Array<Record<string, unknown>> };
  assert.equal(card.header.template, "orange");
  assert.match(JSON.stringify(card), /node-agent/);
});

test("相同 source 和 id 的通用告警只投递一次", async (t) => {
  let calls = 0;
  const feishuFetch: typeof fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({ code: 0 }), {
      headers: { "Content-Type": "application/json" },
    });
  };
  const baseUrl = await startGateway(t, feishuFetch, { genericWebhookSecret: GENERIC_SECRET });
  const rawBody = JSON.stringify({
    id: "cpu-001",
    source: "node-agent",
    severity: "critical",
    title: "CPU 告警",
    body: "CPU 使用率达到 99%",
    ts: NOW,
  });
  const request = () => fetch(`${baseUrl}/api/v1/alerts`, {
    method: "POST",
    headers: genericSignedHeaders(rawBody),
    body: rawBody,
  });

  const first = await request();
  const second = await request();
  assert.equal((await first.json() as { duplicate: boolean }).duplicate, false);
  assert.equal((await second.json() as { duplicate: boolean }).duplicate, true);
  assert.equal(calls, 1);
});

test("通用告警投递失败后允许使用相同 id 重试", async (t) => {
  let calls = 0;
  const feishuFetch: typeof fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify(calls === 1 ? { code: 19001 } : { code: 0 }), {
      headers: { "Content-Type": "application/json" },
    });
  };
  const baseUrl = await startGateway(t, feishuFetch, { genericWebhookSecret: GENERIC_SECRET });
  const rawBody = JSON.stringify({
    id: "memory-001",
    source: "node-agent",
    severity: "warning",
    title: "内存告警",
    body: "内存不足",
    ts: NOW,
  });
  const request = () => fetch(`${baseUrl}/api/v1/alerts`, {
    method: "POST",
    headers: genericSignedHeaders(rawBody),
    body: rawBody,
  });

  assert.equal((await request()).status, 502);
  assert.equal((await request()).status, 200);
  assert.equal(calls, 2);
});

test("未配置通用密钥时通用接口不可见", async (t) => {
  const feishuFetch: typeof fetch = async () => new Response(JSON.stringify({ code: 0 }));
  const baseUrl = await startGateway(t, feishuFetch);
  const rawBody = JSON.stringify({
    id: "hidden-001",
    source: "node-agent",
    severity: "info",
    title: "测试",
    body: "测试",
    ts: NOW,
  });
  const response = await fetch(`${baseUrl}/api/v1/alerts`, {
    method: "POST",
    headers: genericSignedHeaders(rawBody),
    body: rawBody,
  });
  assert.equal(response.status, 404);
});

test("来源专用入口接受上一把独立密钥并路由到指定飞书机器人", async (t) => {
  const sourceSecret = "node-agent-source-secret-at-least-32-bytes";
  const previousSourceSecret = "node-agent-previous-secret-at-least-32-bytes";
  const routeSecret = "ops-feishu-signing-secret";
  let destination = "";
  let forwardedBody: Record<string, unknown> | undefined;
  const feishuFetch: typeof fetch = async (input, init) => {
    destination = String(input);
    forwardedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ code: 0 }), {
      headers: { "Content-Type": "application/json" },
    });
  };
  const baseUrl = await startGateway(t, feishuFetch, {
    feishuRoutes: new Map([
      ["ops", { webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/ops-token", secret: routeSecret }],
    ]),
    genericSources: new Map([
      ["node-agent", { secret: sourceSecret, previousSecret: previousSourceSecret, route: "ops" }],
    ]),
  });
  const rawBody = JSON.stringify({
    id: "route-001",
    source: "node-agent",
    severity: "critical",
    title: "节点异常",
    body: "节点负载过高",
    ts: NOW,
  });

  const response = await fetch(`${baseUrl}/api/v1/alerts/node-agent`, {
    method: "POST",
    headers: genericSignedHeaders(rawBody, NOW, previousSourceSecret),
    body: rawBody,
  });

  assert.equal(response.status, 200);
  assert.match(destination, /ops-token$/);
  assert.equal(
    forwardedBody?.sign,
    createHmac("sha256", `${NOW}\n${routeSecret}`).update("").digest("base64"),
  );
});

test("来源专用入口拒绝路径与载荷来源不一致", async (t) => {
  const sourceSecret = "node-agent-source-secret-at-least-32-bytes";
  let calls = 0;
  const feishuFetch: typeof fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({ code: 0 }));
  };
  const baseUrl = await startGateway(t, feishuFetch, {
    genericSources: new Map([
      ["node-agent", { secret: sourceSecret, route: "default" }],
    ]),
  });
  const rawBody = JSON.stringify({
    id: "route-002",
    source: "other-agent",
    severity: "warning",
    title: "来源错误",
    body: "不应投递",
    ts: NOW,
  });

  const response = await fetch(`${baseUrl}/api/v1/alerts/node-agent`, {
    method: "POST",
    headers: genericSignedHeaders(rawBody, NOW, sourceSecret),
    body: rawBody,
  });

  assert.equal(response.status, 400);
  assert.equal(calls, 0);
});

test("Alertmanager 使用来源 Bearer Token 并路由到指定机器人", async (t) => {
  const sourceSecret = "alertmanager-source-secret-at-least-32-bytes";
  let calls = 0;
  let destination = "";
  let forwardedBody: Record<string, unknown> | undefined;
  const feishuFetch: typeof fetch = async (input, init) => {
    calls += 1;
    destination = String(input);
    forwardedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ code: 0 }), {
      headers: { "Content-Type": "application/json" },
    });
  };
  const baseUrl = await startGateway(t, feishuFetch, {
    feishuRoutes: new Map([
      ["ops", { webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/alertmanager-ops" }],
    ]),
    genericSources: new Map([
      ["prometheus", { secret: sourceSecret, route: "ops" }],
    ]),
  });
  const rawBody = JSON.stringify({
    version: "4",
    groupKey: "{}:{alertname=\"HighLoad\"}",
    status: "firing",
    receiver: "feishu",
    truncatedAlerts: 0,
    commonLabels: { alertname: "HighLoad", severity: "critical" },
    commonAnnotations: { summary: "服务器负载持续过高" },
    alerts: [
      {
        status: "firing",
        labels: { alertname: "HighLoad", instance: "server-01:9100" },
        annotations: { summary: "15 分钟负载超过阈值" },
        startsAt: "2026-09-16T06:00:00Z",
        endsAt: "0001-01-01T00:00:00Z",
        fingerprint: "abc123",
      },
    ],
  });
  const request = () => fetch(`${baseUrl}/api/v1/adapters/alertmanager/prometheus`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${sourceSecret}` },
    body: rawBody,
  });

  const first = await request();
  const duplicate = await request();
  assert.equal(first.status, 200);
  assert.equal((await first.json() as { duplicate: boolean }).duplicate, false);
  assert.equal((await duplicate.json() as { duplicate: boolean }).duplicate, true);
  assert.equal(calls, 1);
  assert.match(destination, /alertmanager-ops$/);
  const card = forwardedBody?.card as { header: { template: string }; elements: Array<Record<string, unknown>> };
  assert.equal(card.header.template, "red");
  assert.match(JSON.stringify(card), /server-01:9100/);
});

test("Alertmanager 拒绝错误 Bearer Token", async (t) => {
  let calls = 0;
  const feishuFetch: typeof fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({ code: 0 }));
  };
  const baseUrl = await startGateway(t, feishuFetch, {
    genericSources: new Map([
      ["prometheus", { secret: "alertmanager-source-secret-at-least-32-bytes", route: "default" }],
    ]),
  });
  const response = await fetch(`${baseUrl}/api/v1/adapters/alertmanager/prometheus`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer wrong-token" },
    body: JSON.stringify({ status: "firing", groupKey: "test", alerts: [{}] }),
  });
  assert.equal(response.status, 401);
  assert.equal(calls, 0);
});

test("Alertmanager 恢复通知映射为绿色卡片", () => {
  const alert = parseAlertmanagerWebhook(JSON.stringify({
    version: "4",
    groupKey: "{}:{alertname=\"DiskFull\"}",
    status: "resolved",
    commonLabels: { alertname: "DiskFull", severity: "critical" },
    alerts: [{ fingerprint: "resolved-001", labels: { instance: "server-02" } }],
  }), "prometheus", NOW);
  const payload = buildFeishuPayload(alert, config(), NOW);
  assert.equal((payload.card as { header: { template: string } }).header.template, "green");
  assert.match(alert.title, /已恢复/);
});

test("Grafana 使用官方 HMAC 签名并映射仪表盘、面板和静默链接", async (t) => {
  const sourceSecret = "grafana-source-secret-at-least-32-bytes";
  let calls = 0;
  let destination = "";
  let forwardedBody: Record<string, unknown> | undefined;
  const feishuFetch: typeof fetch = async (input, init) => {
    calls += 1;
    destination = String(input);
    forwardedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ code: 0 }), {
      headers: { "Content-Type": "application/json" },
    });
  };
  const baseUrl = await startGateway(t, feishuFetch, {
    feishuRoutes: new Map([
      ["ops", { webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/grafana-ops" }],
    ]),
    genericSources: new Map([
      ["grafana-prod", { secret: sourceSecret, route: "ops" }],
    ]),
  });
  const rawBody = JSON.stringify({
    receiver: "production-oncall",
    status: "firing",
    orgId: 1,
    alerts: [
      {
        status: "firing",
        labels: { alertname: "HighCPU", instance: "server-01", severity: "critical" },
        annotations: { summary: "CPU 使用率持续超过 95%" },
        startsAt: "2026-09-16T07:00:00Z",
        endsAt: "0001-01-01T00:00:00Z",
        fingerprint: "grafana-fingerprint-001",
        values: { A: 97.5, B: 1 },
        generatorURL: "https://grafana.example.com/alerting/rules/high-cpu",
        dashboardURL: "https://grafana.example.com/d/server-overview",
        panelURL: "https://grafana.example.com/d/server-overview?viewPanel=12",
        silenceURL: "https://grafana.example.com/alerting/silence/new?matcher=HighCPU",
        imageURL: "javascript:alert(1)",
      },
    ],
    groupLabels: { alertname: "HighCPU" },
    commonLabels: { alertname: "HighCPU", severity: "critical" },
    commonAnnotations: { summary: "生产服务器 CPU 告警" },
    externalURL: "https://grafana.example.com/",
    version: "1",
    groupKey: "{}:{alertname=\"HighCPU\"}",
    truncatedAlerts: 0,
    title: "[FIRING:1] HighCPU",
    state: "alerting",
  });
  const request = () => fetch(`${baseUrl}/api/v1/adapters/grafana/grafana-prod`, {
    method: "POST",
    headers: grafanaSignedHeaders(rawBody, NOW, sourceSecret),
    body: rawBody,
  });

  const first = await request();
  const duplicate = await request();
  assert.equal(first.status, 200);
  assert.equal((await first.json() as { duplicate: boolean }).duplicate, false);
  assert.equal((await duplicate.json() as { duplicate: boolean }).duplicate, true);
  assert.equal(calls, 1);
  assert.match(destination, /grafana-ops$/);
  const card = forwardedBody?.card as { header: { template: string }; elements: Array<Record<string, unknown>> };
  assert.equal(card.header.template, "red");
  const cardJson = JSON.stringify(card);
  assert.match(cardJson, /server-01/);
  assert.match(cardJson, /97\.5/);
  assert.match(cardJson, /server-overview/);
  assert.match(cardJson, /silence\/new/);
  assert.doesNotMatch(cardJson, /javascript:/);
});

test("Grafana 拒绝错误签名和过期时间戳", async (t) => {
  const sourceSecret = "grafana-source-secret-at-least-32-bytes";
  let calls = 0;
  const feishuFetch: typeof fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({ code: 0 }));
  };
  const baseUrl = await startGateway(t, feishuFetch, {
    genericSources: new Map([["grafana-prod", { secret: sourceSecret, route: "default" }]]),
  });
  const rawBody = JSON.stringify({
    status: "firing",
    groupKey: "grafana-test",
    alerts: [{ fingerprint: "grafana-test-001", labels: { alertname: "Test" } }],
  });
  const wrong = await fetch(`${baseUrl}/api/v1/adapters/grafana/grafana-prod`, {
    method: "POST",
    headers: grafanaSignedHeaders(rawBody, NOW, "wrong-secret"),
    body: rawBody,
  });
  const oldTimestamp = NOW - 301;
  const expired = await fetch(`${baseUrl}/api/v1/adapters/grafana/grafana-prod`, {
    method: "POST",
    headers: grafanaSignedHeaders(rawBody, oldTimestamp, sourceSecret),
    body: rawBody,
  });
  assert.equal(wrong.status, 401);
  assert.equal(expired.status, 401);
  assert.equal(calls, 0);
});

test("Grafana 恢复通知映射为绿色卡片", () => {
  const alert = parseGrafanaWebhook(JSON.stringify({
    receiver: "ops",
    status: "resolved",
    groupKey: "{}:{alertname=\"DiskFull\"}",
    commonLabels: { alertname: "DiskFull", severity: "critical" },
    alerts: [{ fingerprint: "grafana-resolved-001", labels: { instance: "server-02" } }],
  }), "grafana-prod", NOW);
  const payload = buildFeishuPayload(alert, config(), NOW);
  assert.equal((payload.card as { header: { template: string } }).header.template, "green");
  assert.match(alert.title, /已恢复/);
});

test("Sentry 使用官方原始请求体签名并转发 Issue 卡片", async (t) => {
  const sourceSecret = "sentry-client-secret-at-least-32-bytes";
  let calls = 0;
  let destination = "";
  let forwardedBody: Record<string, unknown> | undefined;
  const feishuFetch: typeof fetch = async (input, init) => {
    calls += 1;
    destination = String(input);
    forwardedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ code: 0 }), {
      headers: { "Content-Type": "application/json" },
    });
  };
  const baseUrl = await startGateway(t, feishuFetch, {
    feishuRoutes: new Map([
      ["dev", { webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/sentry-dev" }],
    ]),
    genericSources: new Map([
      ["sentry-prod", { secret: sourceSecret, route: "dev" }],
    ]),
  });
  const rawBody = JSON.stringify({
    action: "created",
    installation: { uuid: "installation-id" },
    data: {
      issue: {
        id: "55112233",
        shortId: "API-42",
        title: "TypeError: cannot read properties of undefined",
        culprit: "checkout.submit(order)",
        level: "error",
        project: { id: "100", slug: "checkout-api", name: "Checkout API" },
        permalink: "https://sentry.example.com/issues/55112233/",
      },
    },
    actor: { type: "user", name: "Operator", email: "operator@example.com" },
  });
  const request = () => fetch(`${baseUrl}/api/v1/adapters/sentry/sentry-prod`, {
    method: "POST",
    headers: sentrySignedHeaders(rawBody, "issue", sourceSecret),
    body: rawBody,
  });

  const first = await request();
  const duplicate = await request();
  assert.equal(first.status, 200);
  assert.equal((await first.json() as { duplicate: boolean }).duplicate, false);
  assert.equal((await duplicate.json() as { duplicate: boolean }).duplicate, true);
  assert.equal(calls, 1);
  assert.match(destination, /sentry-dev$/);
  const card = forwardedBody?.card as { header: { template: string }; elements: Array<Record<string, unknown>> };
  assert.equal(card.header.template, "red");
  const cardJson = JSON.stringify(card);
  assert.match(cardJson, /checkout-api/);
  assert.match(cardJson, /API-42/);
  assert.match(cardJson, /issues\/55112233/);
  assert.doesNotMatch(cardJson, /operator@example\.com/);
});

test("Sentry 拒绝错误签名和非告警资源", async (t) => {
  const sourceSecret = "sentry-client-secret-at-least-32-bytes";
  let calls = 0;
  const feishuFetch: typeof fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({ code: 0 }));
  };
  const baseUrl = await startGateway(t, feishuFetch, {
    genericSources: new Map([["sentry-prod", { secret: sourceSecret, route: "default" }]]),
  });
  const rawBody = JSON.stringify({ action: "created", data: { issue: { id: "1", title: "Test" } } });
  const wrong = await fetch(`${baseUrl}/api/v1/adapters/sentry/sentry-prod`, {
    method: "POST",
    headers: sentrySignedHeaders(rawBody, "issue", "wrong-secret"),
    body: rawBody,
  });
  const unsupported = await fetch(`${baseUrl}/api/v1/adapters/sentry/sentry-prod`, {
    method: "POST",
    headers: sentrySignedHeaders(rawBody, "installation", sourceSecret),
    body: rawBody,
  });
  assert.equal(wrong.status, 401);
  assert.equal(unsupported.status, 400);
  assert.equal(calls, 0);
});

test("Sentry Metric Alert 恢复通知映射为绿色卡片", () => {
  const alert = parseSentryWebhook(JSON.stringify({
    action: "resolved",
    data: {
      description_title: "Checkout latency",
      description_text: "p95 latency returned below threshold",
      metric_alert: {
        id: "metric-alert-42",
        title: "Checkout latency",
        level: "critical",
        web_url: "https://sentry.example.com/alerts/rules/42/",
      },
    },
  }), "sentry-prod", "metric_alert", NOW);
  const payload = buildFeishuPayload(alert, config(), NOW);
  assert.equal((payload.card as { header: { template: string } }).header.template, "green");
  assert.match(alert.title, /已解决/);
});

test("SQLite 幂等记录可跨重启保留并在到期后释放", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "server-reminder-feishu-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  let deliveries = 0;
  const deliver = async () => { deliveries += 1; };

  const firstStore = new SqliteIdempotencyStore(dataDir, 60, 100);
  try {
    assert.equal(await firstStore.deliver("node-agent:disk-001", NOW, deliver), "delivered");
  } finally {
    firstStore.close();
  }

  const reopenedStore = new SqliteIdempotencyStore(dataDir, 60, 100);
  try {
    assert.equal(await reopenedStore.deliver("node-agent:disk-001", NOW + 59, deliver), "duplicate");
    assert.equal(await reopenedStore.deliver("node-agent:disk-001", NOW + 60, deliver), "delivered");
  } finally {
    reopenedStore.close();
  }
  assert.equal(deliveries, 2);
});

test("投递历史接口默认关闭并要求独立 Bearer Token", async (t) => {
  const feishuFetch: typeof fetch = async () => new Response(JSON.stringify({ code: 0 }));
  const disabledBaseUrl = await startGateway(t, feishuFetch);
  assert.equal((await fetch(`${disabledBaseUrl}/api/v1/admin/deliveries`)).status, 404);

  const enabledBaseUrl = await startGateway(t, feishuFetch, { adminApiToken: ADMIN_TOKEN });
  assert.equal((await fetch(`${enabledBaseUrl}/api/v1/admin/deliveries`)).status, 401);
  assert.equal((await fetch(`${enabledBaseUrl}/api/v1/admin/deliveries`, {
    headers: { Authorization: "Bearer wrong-token" },
  })).status, 401);
});

test("测试投递接口默认关闭并要求独立 Bearer Token", async (t) => {
  const feishuFetch: typeof fetch = async () => new Response(JSON.stringify({ code: 0 }));
  const disabledBaseUrl = await startGateway(t, feishuFetch);
  assert.equal((await fetch(`${disabledBaseUrl}/api/v1/admin/test-delivery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  })).status, 404);

  const enabledBaseUrl = await startGateway(t, feishuFetch, { testApiToken: TEST_TOKEN });
  assert.equal((await fetch(`${enabledBaseUrl}/api/v1/admin/test-delivery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  })).status, 401);
  assert.equal((await fetch(`${enabledBaseUrl}/api/v1/admin/test-delivery`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${ADMIN_TOKEN}` },
    body: "{}",
  })).status, 401);
});

test("测试投递使用固定消息、命名路由和独立冷却时间", async (t) => {
  let calls = 0;
  let destination = "";
  let forwardedBody: Record<string, unknown> | undefined;
  const feishuFetch: typeof fetch = async (input, init) => {
    calls += 1;
    destination = String(input);
    forwardedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ code: 0 }), {
      headers: { "Content-Type": "application/json" },
    });
  };
  const baseUrl = await startGateway(t, feishuFetch, {
    testApiToken: TEST_TOKEN,
    adminApiToken: ADMIN_TOKEN,
    metricsApiToken: METRICS_TOKEN,
    testDeliveryCooldownSeconds: 30,
    feishuRoutes: new Map([
      ["ops", { webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/test-ops" }],
    ]),
  });
  const send = (body: string) => fetch(`${baseUrl}/api/v1/admin/test-delivery`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${TEST_TOKEN}` },
    body,
  });

  const injected = await send(JSON.stringify({ route: "ops", title: "任意消息注入" }));
  assert.equal(injected.status, 400);
  assert.equal(calls, 0);

  const first = await send(JSON.stringify({ route: "ops" }));
  const limited = await send(JSON.stringify({ route: "ops" }));
  assert.equal(first.status, 200);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "30");
  assert.equal(calls, 1);
  assert.match(destination, /test-ops$/);
  const cardJson = JSON.stringify(forwardedBody?.card);
  assert.match(cardJson, /飞书机器人测试/);
  assert.match(cardJson, /v1\.3\.0/);
  assert.doesNotMatch(cardJson, /任意消息注入/);

  const history = await fetch(`${baseUrl}/api/v1/admin/deliveries?source=admin-test`, {
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  const historyBody = await history.text();
  assert.match(historyBody, /"adapter":"test"/);
  assert.match(historyBody, /"status":"delivered"/);
  assert.match(historyBody, /"status":"rate_limited"/);
  assert.doesNotMatch(historyBody, /test-ops/);

  const metrics = await fetch(`${baseUrl}/metrics`, {
    headers: { Authorization: `Bearer ${METRICS_TOKEN}` },
  });
  const metricsBody = await metrics.text();
  assert.match(metricsBody, /adapter="test",outcome="delivered"} 1/);
  assert.match(metricsBody, /adapter="test",outcome="rate_limited"} 1/);
});

test("指标接口默认关闭并使用独立 Bearer Token", async (t) => {
  const feishuFetch: typeof fetch = async () => new Response(JSON.stringify({ code: 0 }));
  const disabledBaseUrl = await startGateway(t, feishuFetch);
  assert.equal((await fetch(`${disabledBaseUrl}/metrics`)).status, 404);

  const enabledBaseUrl = await startGateway(t, feishuFetch, { metricsApiToken: METRICS_TOKEN });
  assert.equal((await fetch(`${enabledBaseUrl}/metrics`, {
    headers: { Authorization: "Bearer wrong-token" },
  })).status, 401);
  const response = await fetch(`${enabledBaseUrl}/metrics`, {
    headers: { Authorization: `Bearer ${METRICS_TOKEN}` },
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /text\/plain/);
  const body = await response.text();
  assert.match(body, /server_reminder_feishu_uptime_seconds 0/);
  assert.match(body, /adapter="server-ssl",outcome="delivered"} 0/);
  assert.match(body, /feishu_requests_total\{outcome="success"} 0/);
  assert.match(body, /feishu_request_duration_seconds_count 0/);
  assert.match(body, /circuit_rejections_total 0/);
  assert.match(body, /circuit_open_routes 0/);
  assert.doesNotMatch(body, /token|webhook|source=/i);
});

test("飞书连续失败会按路由熔断并在冷却后探测恢复", async (t) => {
  let now = NOW;
  let calls = 0;
  const feishuFetch: typeof fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify(calls <= 2 ? { code: 19001, msg: "failed" } : { code: 0 }), {
      headers: { "Content-Type": "application/json" },
    });
  };
  const baseUrl = await startGateway(t, feishuFetch, {
    metricsApiToken: METRICS_TOKEN,
    feishuCircuitFailureThreshold: 2,
    feishuCircuitCooldownSeconds: 30,
  }, undefined, undefined, () => now);
  const send = (suffix: string) => {
    const rawBody = JSON.stringify({ title: `熔断测试 ${suffix}`, body: "告警正文", ts: now });
    return fetch(`${baseUrl}/api/v1/alerts/server-ssl`, {
      method: "POST",
      headers: signedHeaders(rawBody, now),
      body: rawBody,
    });
  };

  assert.equal((await send("one")).status, 502);
  assert.equal((await send("two")).status, 502);
  const rejected = await send("three");
  assert.equal(rejected.status, 502);
  assert.equal(rejected.headers.get("retry-after"), "30");
  assert.equal((await rejected.json() as { error: string }).error, "feishu_circuit_open");
  assert.equal(calls, 2);

  let metrics = await (await fetch(`${baseUrl}/metrics`, {
    headers: { Authorization: `Bearer ${METRICS_TOKEN}` },
  })).text();
  assert.match(metrics, /feishu_requests_total\{outcome="business_error"} 2/);
  assert.match(metrics, /feishu_request_duration_seconds_count 2/);
  assert.match(metrics, /circuit_rejections_total 1/);
  assert.match(metrics, /circuit_open_routes 1/);

  now += 30;
  assert.equal((await send("probe")).status, 200);
  assert.equal(calls, 3);
  metrics = await (await fetch(`${baseUrl}/metrics`, {
    headers: { Authorization: `Bearer ${METRICS_TOKEN}` },
  })).text();
  assert.match(metrics, /feishu_requests_total\{outcome="success"} 1/);
  assert.match(metrics, /circuit_open_routes 0/);
});

test("按来源限流实际投递但不拦截幂等重复请求", async (t) => {
  let calls = 0;
  const feishuFetch: typeof fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({ code: 0 }), {
      headers: { "Content-Type": "application/json" },
    });
  };
  const baseUrl = await startGateway(t, feishuFetch, {
    genericWebhookSecret: GENERIC_SECRET,
    adminApiToken: ADMIN_TOKEN,
    metricsApiToken: METRICS_TOKEN,
    rateLimitRequestsPerMinute: 1,
  });
  const send = async (id: string, source = "node-agent") => {
    const rawBody = JSON.stringify({
      id,
      source,
      severity: "critical",
      title: "限流测试",
      body: "告警正文",
      ts: NOW,
    });
    return fetch(`${baseUrl}/api/v1/alerts`, {
      method: "POST",
      headers: genericSignedHeaders(rawBody),
      body: rawBody,
    });
  };

  const rejectedBody = JSON.stringify({
    id: "limit-rejected",
    source: "node-agent",
    severity: "critical",
    title: "错误签名",
    body: "不应消耗限流额度",
    ts: NOW,
  });
  assert.equal((await fetch(`${baseUrl}/api/v1/alerts`, {
    method: "POST",
    headers: genericSignedHeaders(rejectedBody, NOW, "wrong-secret"),
    body: rejectedBody,
  })).status, 401);
  assert.equal((await send("limit-001")).status, 200);
  const duplicate = await send("limit-001");
  assert.equal(duplicate.status, 200);
  assert.equal((await duplicate.json() as { duplicate: boolean }).duplicate, true);
  const limited = await send("limit-002");
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal((await send("limit-other", "other-agent")).status, 200);
  assert.equal(calls, 2);

  const history = await fetch(`${baseUrl}/api/v1/admin/deliveries?status=rate_limited`, {
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  const historyBody = await history.text();
  assert.equal(history.status, 200);
  assert.match(historyBody, /"status":"rate_limited"/);
  assert.doesNotMatch(historyBody, /limit-002|告警正文/);

  const metrics = await fetch(`${baseUrl}/metrics`, {
    headers: { Authorization: `Bearer ${METRICS_TOKEN}` },
  });
  const metricsBody = await metrics.text();
  assert.match(metricsBody, /adapter="generic",outcome="delivered"} 2/);
  assert.match(metricsBody, /adapter="generic",outcome="duplicate"} 1/);
  assert.match(metricsBody, /adapter="generic",outcome="rate_limited"} 1/);
  assert.match(metricsBody, /server_reminder_feishu_rate_limit_active_sources 2/);
});

test("令牌桶按时间补充额度并清理闲置来源", () => {
  const limiter = new TokenBucketRateLimiter(2, 10);
  assert.equal(limiter.take("node-agent", 100).allowed, true);
  assert.equal(limiter.take("node-agent", 100).allowed, true);
  assert.deepEqual(limiter.take("node-agent", 100), { allowed: false, retryAfterSeconds: 30 });
  assert.equal(limiter.take("node-agent", 130).allowed, true);
  assert.equal(limiter.activeSources(189), 1);
  assert.equal(limiter.activeSources(190), 0);

  const bounded = new TokenBucketRateLimiter(1, 10);
  for (let index = 0; index < 12; index += 1) {
    assert.equal(bounded.take(`source-${index}`, 200).allowed, true);
  }
  assert.equal(bounded.activeSources(200), 10);
});

test("投递历史记录成功、重复与失败且不返回告警正文", async (t) => {
  let calls = 0;
  const feishuFetch: typeof fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify(calls === 2 ? { code: 19001 } : { code: 0 }), {
      headers: { "Content-Type": "application/json" },
    });
  };
  const baseUrl = await startGateway(t, feishuFetch, {
    genericWebhookSecret: GENERIC_SECRET,
    adminApiToken: ADMIN_TOKEN,
  });
  const send = async (id: string, body: string) => {
    const rawBody = JSON.stringify({
      id,
      source: "node-agent",
      severity: "warning",
      title: "历史测试",
      body,
      ts: NOW,
    });
    return fetch(`${baseUrl}/api/v1/alerts`, {
      method: "POST",
      headers: genericSignedHeaders(rawBody),
      body: rawBody,
    });
  };

  assert.equal((await send("history-ok", "敏感正文-不得存储")).status, 200);
  assert.equal((await send("history-ok", "敏感正文-不得存储")).status, 200);
  assert.equal((await send("history-failed", "另一段敏感正文")).status, 502);

  const response = await fetch(`${baseUrl}/api/v1/admin/deliveries?source=node-agent&limit=10`, {
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  assert.equal(response.status, 200);
  const rawResult = await response.text();
  assert.doesNotMatch(rawResult, /敏感正文|history-ok|history-failed/);
  const result = JSON.parse(rawResult) as {
    items: Array<{ status: string; adapter: string; eventHash: string; requestId: string }>;
  };
  assert.deepEqual(result.items.map((item) => item.status), ["failed", "duplicate", "delivered"]);
  assert.ok(result.items.every((item) => item.adapter === "generic"));
  assert.ok(result.items.every((item) => /^[0-9a-f]{64}$/.test(item.eventHash)));
  assert.ok(result.items.every((item) => /^[0-9a-f-]{36}$/.test(item.requestId)));
});

test("历史写入失败不会把已成功的飞书投递改为失败", async (t) => {
  const feishuFetch: typeof fetch = async () => new Response(JSON.stringify({ code: 0 }), {
    headers: { "Content-Type": "application/json" },
  });
  const brokenHistory: DeliveryHistoryStore = {
    record: () => { throw new Error("database unavailable"); },
    list: () => ({ items: [] }),
  };
  const baseUrl = await startGateway(t, feishuFetch, {}, brokenHistory);
  const rawBody = JSON.stringify({ title: "历史故障", body: "飞书仍已接收", ts: NOW });
  const response = await fetch(`${baseUrl}/api/v1/alerts/server-ssl`, {
    method: "POST",
    headers: signedHeaders(rawBody),
    body: rawBody,
  });
  assert.equal(response.status, 200);
});

test("SQLite 投递历史支持保留期、条数上限和游标查询", (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "server-reminder-history-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const store = new SqliteDeliveryHistoryStore(dataDir, 60, 2);
  t.after(() => store.close());

  for (let index = 1; index <= 3; index += 1) {
    store.record({
      requestId: `00000000-0000-4000-8000-00000000000${index}`,
      source: "node-agent",
      adapter: "generic",
      status: index === 3 ? "failed" : "delivered",
      eventHash: String(index).repeat(64),
      occurredAt: NOW + index,
    });
  }
  const firstPage = store.list({ limit: 1 });
  assert.equal(firstPage.items[0]?.status, "failed");
  const nextCursor = firstPage.nextCursor;
  assert.ok(nextCursor !== undefined);
  const secondPage = store.list({ limit: 1, before: nextCursor });
  assert.equal(secondPage.items[0]?.sequence, 2);
  assert.equal(store.list({ limit: 10 }).items.length, 2);

  store.record({
    requestId: "00000000-0000-4000-8000-000000000004",
    source: "prometheus",
    adapter: "alertmanager",
    status: "delivered",
    eventHash: "4".repeat(64),
    occurredAt: NOW + 100,
  });
  assert.deepEqual(store.list({ limit: 10, source: "node-agent" }).items, []);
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
  assert.equal((await live.json() as { version: string }).version, "1.3.0");
  assert.equal((await ready.json() as { version: string }).version, "1.3.0");
});

test("draining 阶段 readiness 和新告警返回可重试的 503", async (t) => {
  let ready = true;
  let calls = 0;
  const feishuFetch: typeof fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({ code: 0 }));
  };
  const baseUrl = await startGateway(t, feishuFetch, {}, undefined, () => ready);
  assert.equal((await fetch(`${baseUrl}/health/ready`)).status, 200);

  ready = false;
  const readiness = await fetch(`${baseUrl}/health/ready`);
  assert.equal(readiness.status, 503);
  assert.equal(readiness.headers.get("retry-after"), "1");
  assert.deepEqual(await readiness.json(), { status: "draining" });
  assert.equal((await fetch(`${baseUrl}/health/live`)).status, 200);

  const rawBody = JSON.stringify({ title: "关闭窗口测试", body: "不应调用飞书", ts: NOW });
  const alert = await fetch(`${baseUrl}/api/v1/alerts/server-ssl`, {
    method: "POST",
    headers: signedHeaders(rawBody),
    body: rawBody,
  });
  assert.equal(alert.status, 503);
  assert.equal(alert.headers.get("retry-after"), "1");
  assert.equal(calls, 0);
});
