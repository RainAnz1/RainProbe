import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { loadConfig } from "../src/config.js";

const CONFIG_NAMES = [
  "SERVER_SSL_WEBHOOK_SECRET",
  "SERVER_SSL_WEBHOOK_SECRET_PREVIOUS",
  "GENERIC_WEBHOOK_SECRET",
  "GENERIC_WEBHOOK_SECRET_PREVIOUS",
  "FEISHU_WEBHOOK_URL",
  "FEISHU_SECRET",
  "FEISHU_ROUTES_JSON",
  "GENERIC_SOURCES_JSON",
  "ADMIN_API_TOKEN",
  "HISTORY_RETENTION_DAYS",
  "HISTORY_MAX_ENTRIES",
  "METRICS_API_TOKEN",
  "RATE_LIMIT_REQUESTS_PER_MINUTE",
  "RATE_LIMIT_MAX_SOURCES",
  "GRAFANA_DEDUP_SECONDS",
  "SENTRY_DEDUP_SECONDS",
  "SHUTDOWN_DRAIN_MS",
  "SHUTDOWN_GRACE_MS",
  "TEST_API_TOKEN",
  "TEST_DELIVERY_COOLDOWN_SECONDS",
  "FEISHU_CIRCUIT_FAILURE_THRESHOLD",
  "FEISHU_CIRCUIT_COOLDOWN_SECONDS",
] as const;

function configure(t: TestContext, values: Partial<Record<(typeof CONFIG_NAMES)[number], string>>): void {
  const original = new Map(CONFIG_NAMES.map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of original) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  for (const name of CONFIG_NAMES) delete process.env[name];
  Object.assign(process.env, {
    SERVER_SSL_WEBHOOK_SECRET: "server-ssl-secret-at-least-32-bytes",
    FEISHU_WEBHOOK_URL: "https://open.feishu.cn/open-apis/bot/v2/hook/default-token",
    ...values,
  });
}

test("解析来源独立密钥和命名飞书路由", (t) => {
  configure(t, {
    FEISHU_ROUTES_JSON: JSON.stringify({
      ops: {
        webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/ops-token",
        secret: "ops-signing-secret",
      },
    }),
    GENERIC_SOURCES_JSON: JSON.stringify({
      "node-agent": {
        secret: "node-agent-source-secret-at-least-32-bytes",
        previousSecret: "node-agent-previous-secret-at-least-32-bytes",
        route: "ops",
      },
    }),
  });

  const config = loadConfig();
  assert.equal(config.feishuRoutes.get("ops")?.secret, "ops-signing-secret");
  assert.deepEqual(config.genericSources.get("node-agent"), {
    secret: "node-agent-source-secret-at-least-32-bytes",
    previousSecret: "node-agent-previous-secret-at-least-32-bytes",
    route: "ops",
  });

  process.env.GENERIC_SOURCES_JSON = JSON.stringify({
    "node-agent": {
      secret: "node-agent-source-secret-at-least-32-bytes",
      previousSecret: "node-agent-source-secret-at-least-32-bytes",
      route: "ops",
    },
  });
  assert.throws(() => loadConfig(), /不能与当前密钥相同/);
});

test("解析顶层轮换密钥并拒绝无效过渡配置", (t) => {
  configure(t, {
    SERVER_SSL_WEBHOOK_SECRET_PREVIOUS: "server-ssl-previous-secret-at-least-32-bytes",
    GENERIC_WEBHOOK_SECRET: "generic-current-secret-at-least-32-bytes",
    GENERIC_WEBHOOK_SECRET_PREVIOUS: "generic-previous-secret-at-least-32-bytes",
  });
  const config = loadConfig();
  assert.equal(config.serverSslWebhookPreviousSecret, "server-ssl-previous-secret-at-least-32-bytes");
  assert.equal(config.genericWebhookPreviousSecret, "generic-previous-secret-at-least-32-bytes");

  process.env.SERVER_SSL_WEBHOOK_SECRET_PREVIOUS = "too-short";
  assert.throws(() => loadConfig(), /至少需要 32 字节/);

  process.env.SERVER_SSL_WEBHOOK_SECRET_PREVIOUS = process.env.SERVER_SSL_WEBHOOK_SECRET;
  assert.throws(() => loadConfig(), /不能与当前密钥相同/);

  delete process.env.SERVER_SSL_WEBHOOK_SECRET_PREVIOUS;
  delete process.env.GENERIC_WEBHOOK_SECRET;
  assert.throws(() => loadConfig(), /需要同时配置 GENERIC_WEBHOOK_SECRET/);
});

test("拒绝来源引用不存在的飞书路由", (t) => {
  configure(t, {
    GENERIC_SOURCES_JSON: JSON.stringify({
      "node-agent": {
        secret: "node-agent-source-secret-at-least-32-bytes",
        route: "missing",
      },
    }),
  });

  assert.throws(() => loadConfig(), /不存在的飞书路由/);
});

test("解析投递历史管理配置并拒绝过短令牌", (t) => {
  configure(t, {
    ADMIN_API_TOKEN: "delivery-history-admin-token-at-least-32-bytes",
    HISTORY_RETENTION_DAYS: "14",
    HISTORY_MAX_ENTRIES: "5000",
  });
  const config = loadConfig();
  assert.equal(config.adminApiToken, "delivery-history-admin-token-at-least-32-bytes");
  assert.equal(config.historyRetentionSeconds, 14 * 86_400);
  assert.equal(config.historyMaxEntries, 5000);

  process.env.ADMIN_API_TOKEN = "too-short";
  assert.throws(() => loadConfig(), /ADMIN_API_TOKEN 至少需要 32 字节/);
});

test("解析指标令牌和来源限流配置", (t) => {
  configure(t, {
    METRICS_API_TOKEN: "prometheus-metrics-token-at-least-32-bytes",
    RATE_LIMIT_REQUESTS_PER_MINUTE: "120",
    RATE_LIMIT_MAX_SOURCES: "500",
  });
  const config = loadConfig();
  assert.equal(config.metricsApiToken, "prometheus-metrics-token-at-least-32-bytes");
  assert.equal(config.rateLimitRequestsPerMinute, 120);
  assert.equal(config.rateLimitMaxSources, 500);

  process.env.METRICS_API_TOKEN = "too-short";
  assert.throws(() => loadConfig(), /METRICS_API_TOKEN 至少需要 32 字节/);
});

test("解析 Grafana 短期去重窗口", (t) => {
  configure(t, { GRAFANA_DEDUP_SECONDS: "600" });
  assert.equal(loadConfig().grafanaDedupSeconds, 600);
});

test("解析 Sentry 短期去重窗口", (t) => {
  configure(t, { SENTRY_DEDUP_SECONDS: "900" });
  assert.equal(loadConfig().sentryDedupSeconds, 900);
});

test("解析优雅停机时间并拒绝无效窗口", (t) => {
  configure(t, { SHUTDOWN_DRAIN_MS: "2000", SHUTDOWN_GRACE_MS: "15000" });
  const config = loadConfig();
  assert.equal(config.shutdownDrainMs, 2000);
  assert.equal(config.shutdownGraceMs, 15000);

  process.env.SHUTDOWN_DRAIN_MS = "15000";
  assert.throws(() => loadConfig(), /必须小于/);
});

test("解析测试投递令牌和冷却时间并拒绝过短令牌", (t) => {
  configure(t, {
    TEST_API_TOKEN: "test-delivery-admin-token-at-least-32-bytes",
    TEST_DELIVERY_COOLDOWN_SECONDS: "90",
  });
  const config = loadConfig();
  assert.equal(config.testApiToken, "test-delivery-admin-token-at-least-32-bytes");
  assert.equal(config.testDeliveryCooldownSeconds, 90);

  process.env.TEST_API_TOKEN = "too-short";
  assert.throws(() => loadConfig(), /TEST_API_TOKEN 至少需要 32 字节/);
});

test("解析飞书熔断阈值和冷却时间", (t) => {
  configure(t, {
    FEISHU_CIRCUIT_FAILURE_THRESHOLD: "3",
    FEISHU_CIRCUIT_COOLDOWN_SECONDS: "120",
  });
  const config = loadConfig();
  assert.equal(config.feishuCircuitFailureThreshold, 3);
  assert.equal(config.feishuCircuitCooldownSeconds, 120);

  process.env.FEISHU_CIRCUIT_FAILURE_THRESHOLD = "-1";
  assert.throws(() => loadConfig(), /FEISHU_CIRCUIT_FAILURE_THRESHOLD/);
  process.env.FEISHU_CIRCUIT_FAILURE_THRESHOLD = "0";
  process.env.FEISHU_CIRCUIT_COOLDOWN_SECONDS = "4";
  assert.throws(() => loadConfig(), /FEISHU_CIRCUIT_COOLDOWN_SECONDS/);
});
