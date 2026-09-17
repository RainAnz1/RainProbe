import type { FeishuTarget, GatewayConfig, GenericSourceConfig } from "./types.js";

const CONFIG_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`缺少必填环境变量 ${name}`);
  return value;
}

function integer(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  const value = raw ? Number(raw) : fallback;
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} 必须是 ${min}-${max} 的整数`);
  }
  return value;
}

function nonNegativeInteger(name: string, fallback: number, max: number): number {
  return integer(name, fallback, 0, max);
}

function httpUrl(name: string): string {
  const value = required(name);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} 不是合法 URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${name} 只允许 HTTP(S) URL`);
  }
  return value;
}

function parseJsonObject(name: string): Record<string, unknown> {
  const raw = process.env[name]?.trim();
  if (!raw) return {};
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(`${name} 不是合法 JSON`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${name} 必须是 JSON 对象`);
  }
  return value as Record<string, unknown>;
}

function validateConfigId(name: string, id: string): void {
  if (!CONFIG_ID.test(id) || id === "default") {
    throw new Error(`${name} 包含无效或保留的标识符`);
  }
}

function validatePreviousSecret(name: string, value: unknown, current: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || Buffer.byteLength(value.trim(), "utf8") < 32) {
    throw new Error(`${name} 至少需要 32 字节`);
  }
  const previous = value.trim();
  if (previous === current) throw new Error(`${name} 不能与当前密钥相同`);
  return previous;
}

function parseFeishuRoutes(): Map<string, FeishuTarget> {
  const routes = new Map<string, FeishuTarget>();
  for (const [id, rawValue] of Object.entries(parseJsonObject("FEISHU_ROUTES_JSON"))) {
    validateConfigId("FEISHU_ROUTES_JSON", id);
    if (!rawValue || typeof rawValue !== "object" || Array.isArray(rawValue)) {
      throw new Error(`飞书路由 ${id} 必须是 JSON 对象`);
    }
    const value = rawValue as Record<string, unknown>;
    if (typeof value.webhookUrl !== "string") throw new Error(`飞书路由 ${id} 缺少 webhookUrl`);
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(value.webhookUrl);
    } catch {
      throw new Error(`飞书路由 ${id} 的 webhookUrl 无效`);
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error(`飞书路由 ${id} 的 webhookUrl 只允许 HTTP(S)`);
    }
    if (value.secret !== undefined && typeof value.secret !== "string") {
      throw new Error(`飞书路由 ${id} 的 secret 必须是字符串`);
    }
    const secret = typeof value.secret === "string" ? value.secret.trim() : "";
    routes.set(id, { webhookUrl: value.webhookUrl, ...(secret ? { secret } : {}) });
  }
  return routes;
}

function parseGenericSources(routes: Map<string, FeishuTarget>): Map<string, GenericSourceConfig> {
  const sources = new Map<string, GenericSourceConfig>();
  for (const [id, rawValue] of Object.entries(parseJsonObject("GENERIC_SOURCES_JSON"))) {
    validateConfigId("GENERIC_SOURCES_JSON", id);
    if (!rawValue || typeof rawValue !== "object" || Array.isArray(rawValue)) {
      throw new Error(`通用来源 ${id} 必须是 JSON 对象`);
    }
    const value = rawValue as Record<string, unknown>;
    if (typeof value.secret !== "string" || Buffer.byteLength(value.secret.trim(), "utf8") < 32) {
      throw new Error(`通用来源 ${id} 的 secret 至少需要 32 字节`);
    }
    const secret = value.secret.trim();
    const previousSecret = validatePreviousSecret(`通用来源 ${id} 的 previousSecret`, value.previousSecret, secret);
    const route = value.route === undefined ? "default" : value.route;
    if (typeof route !== "string" || (route !== "default" && !routes.has(route))) {
      throw new Error(`通用来源 ${id} 引用了不存在的飞书路由`);
    }
    sources.set(id, { secret, ...(previousSecret ? { previousSecret } : {}), route });
  }
  return sources;
}

export function loadConfig(): GatewayConfig {
  const serverSslWebhookSecret = required("SERVER_SSL_WEBHOOK_SECRET");
  if (Buffer.byteLength(serverSslWebhookSecret, "utf8") < 32) {
    throw new Error("SERVER_SSL_WEBHOOK_SECRET 至少需要 32 字节");
  }
  const serverSslWebhookPreviousSecret = validatePreviousSecret(
    "SERVER_SSL_WEBHOOK_SECRET_PREVIOUS",
    process.env.SERVER_SSL_WEBHOOK_SECRET_PREVIOUS?.trim() || undefined,
    serverSslWebhookSecret,
  );

  const genericWebhookSecret = process.env.GENERIC_WEBHOOK_SECRET?.trim();
  if (genericWebhookSecret && Buffer.byteLength(genericWebhookSecret, "utf8") < 32) {
    throw new Error("GENERIC_WEBHOOK_SECRET 至少需要 32 字节");
  }
  const genericPreviousRaw = process.env.GENERIC_WEBHOOK_SECRET_PREVIOUS?.trim() || undefined;
  if (genericPreviousRaw && !genericWebhookSecret) {
    throw new Error("GENERIC_WEBHOOK_SECRET_PREVIOUS 需要同时配置 GENERIC_WEBHOOK_SECRET");
  }
  const genericWebhookPreviousSecret = genericWebhookSecret
    ? validatePreviousSecret("GENERIC_WEBHOOK_SECRET_PREVIOUS", genericPreviousRaw, genericWebhookSecret)
    : undefined;
  const feishuSecret = process.env.FEISHU_SECRET?.trim();
  const adminApiToken = process.env.ADMIN_API_TOKEN?.trim();
  if (adminApiToken && Buffer.byteLength(adminApiToken, "utf8") < 32) {
    throw new Error("ADMIN_API_TOKEN 至少需要 32 字节");
  }
  const metricsApiToken = process.env.METRICS_API_TOKEN?.trim();
  if (metricsApiToken && Buffer.byteLength(metricsApiToken, "utf8") < 32) {
    throw new Error("METRICS_API_TOKEN 至少需要 32 字节");
  }
  const testApiToken = process.env.TEST_API_TOKEN?.trim();
  if (testApiToken && Buffer.byteLength(testApiToken, "utf8") < 32) {
    throw new Error("TEST_API_TOKEN 至少需要 32 字节");
  }
  const feishuRoutes = parseFeishuRoutes();
  const genericSources = parseGenericSources(feishuRoutes);
  const shutdownDrainMs = nonNegativeInteger("SHUTDOWN_DRAIN_MS", 1_000, 60_000);
  const shutdownGraceMs = integer("SHUTDOWN_GRACE_MS", 10_000, 1_000, 120_000);
  if (shutdownDrainMs >= shutdownGraceMs) {
    throw new Error("SHUTDOWN_DRAIN_MS 必须小于 SHUTDOWN_GRACE_MS");
  }
  return {
    host: process.env.HOST?.trim() || "0.0.0.0",
    port: integer("PORT", 3000, 1, 65_535),
    timeZone: process.env.TZ?.trim() || "Asia/Shanghai",
    dataDir: process.env.DATA_DIR?.trim() || "./data",
    shutdownDrainMs,
    shutdownGraceMs,
    serverSslWebhookSecret,
    ...(serverSslWebhookPreviousSecret ? { serverSslWebhookPreviousSecret } : {}),
    ...(genericWebhookSecret ? { genericWebhookSecret } : {}),
    ...(genericWebhookPreviousSecret ? { genericWebhookPreviousSecret } : {}),
    webhookMaxClockSkewSeconds: integer("WEBHOOK_MAX_CLOCK_SKEW_SECONDS", 300, 1, 3_600),
    idempotencyTtlSeconds: integer("IDEMPOTENCY_TTL_SECONDS", 86_400, 60, 604_800),
    idempotencyMaxEntries: integer("IDEMPOTENCY_MAX_ENTRIES", 10_000, 100, 100_000),
    alertmanagerDedupSeconds: integer("ALERTMANAGER_DEDUP_SECONDS", 300, 60, 3_600),
    grafanaDedupSeconds: integer("GRAFANA_DEDUP_SECONDS", 300, 60, 3_600),
    sentryDedupSeconds: integer("SENTRY_DEDUP_SECONDS", 300, 60, 3_600),
    historyRetentionSeconds: integer("HISTORY_RETENTION_DAYS", 30, 1, 365) * 86_400,
    historyMaxEntries: integer("HISTORY_MAX_ENTRIES", 10_000, 100, 100_000),
    ...(adminApiToken ? { adminApiToken } : {}),
    ...(metricsApiToken ? { metricsApiToken } : {}),
    ...(testApiToken ? { testApiToken } : {}),
    testDeliveryCooldownSeconds: integer("TEST_DELIVERY_COOLDOWN_SECONDS", 30, 5, 3_600),
    rateLimitRequestsPerMinute: nonNegativeInteger("RATE_LIMIT_REQUESTS_PER_MINUTE", 0, 60_000),
    rateLimitMaxSources: integer("RATE_LIMIT_MAX_SOURCES", 1_000, 10, 100_000),
    feishuWebhookUrl: httpUrl("FEISHU_WEBHOOK_URL"),
    ...(feishuSecret ? { feishuSecret } : {}),
    feishuRoutes,
    genericSources,
    feishuTimeoutMs: integer("FEISHU_TIMEOUT_MS", 10_000, 100, 60_000),
    feishuCircuitFailureThreshold: nonNegativeInteger("FEISHU_CIRCUIT_FAILURE_THRESHOLD", 5, 100),
    feishuCircuitCooldownSeconds: integer("FEISHU_CIRCUIT_COOLDOWN_SECONDS", 60, 5, 3_600),
  };
}
