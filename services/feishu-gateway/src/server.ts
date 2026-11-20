import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { parseAlertmanagerWebhook } from "./alertmanager.js";
import { CircuitOpenError, FeishuCircuitBreaker } from "./circuit-breaker.js";
import { DeliveryError, sendToFeishu } from "./feishu.js";
import { parseGrafanaWebhook, verifyGrafanaSignature } from "./grafana.js";
import { parseGenericAlert, verifyGenericSignature } from "./generic.js";
import {
  MemoryDeliveryHistoryStore,
  parseDeliveryHistoryQuery,
  type DeliveryAdapter,
  type DeliveryHistoryStore,
  type DeliveryStatus,
} from "./history.js";
import { MemoryIdempotencyStore, type IdempotencyStore } from "./idempotency.js";
import { GatewayMetrics } from "./metrics.js";
import {
  RateLimitError,
  TokenBucketRateLimiter,
  type SourceRateLimiter,
} from "./rate-limit.js";
import { parseServerSslAlert, verifyServerSslSignature } from "./server-ssl.js";
import { parseSentryWebhook, verifySentrySignature } from "./sentry.js";
import { RequestError, verifyBearerToken } from "./signature.js";
import type { AlertMessage, FeishuTarget, GatewayConfig } from "./types.js";
import { SERVICE_VERSION } from "./version.js";

const MAX_BODY_BYTES = 64 * 1024;
const SAFE_ROUTE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function rotatedSecrets(current: string, previous?: string): readonly string[] {
  return previous ? [current, previous] : [current];
}

function parseTestDeliveryRoute(rawBody: string): string {
  let value: unknown;
  try {
    value = JSON.parse(rawBody);
  } catch {
    throw new RequestError(400, "请求体不是合法 JSON");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new RequestError(400, "请求体必须是 JSON 对象");
  }
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => key !== "route")) {
    throw new RequestError(400, "测试投递只允许 route 字段");
  }
  if (input.route === undefined) return "default";
  if (typeof input.route !== "string" || (input.route !== "default" && !SAFE_ROUTE_ID.test(input.route))) {
    throw new RequestError(400, "route 必须是有效的路由标识符");
  }
  return input.route;
}

interface Dependencies {
  fetchImpl?: typeof fetch;
  nowSeconds?: () => number;
  idempotencyStore?: IdempotencyStore;
  deliveryHistoryStore?: DeliveryHistoryStore;
  rateLimiter?: SourceRateLimiter;
  metrics?: GatewayMetrics;
  isReady?: () => boolean;
}

function json(
  response: ServerResponse,
  status: number,
  value: unknown,
  requestId?: string,
  extraHeaders: Record<string, string> = {},
): void {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    ...extraHeaders,
    ...(requestId ? { "X-Request-Id": requestId } : {}),
  });
  response.end(body);
}

function text(response: ServerResponse, status: number, body: string, contentType: string): void {
  response.writeHead(status, {
    "Content-Type": contentType,
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  response.end(body);
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new RequestError(413, "请求体超过 64 KiB");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createGatewayServer(config: GatewayConfig, dependencies: Dependencies = {}): Server {
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const nowSeconds = dependencies.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  const idempotency = dependencies.idempotencyStore
    ?? new MemoryIdempotencyStore(config.idempotencyTtlSeconds, config.idempotencyMaxEntries);
  const deliveryHistory = dependencies.deliveryHistoryStore
    ?? new MemoryDeliveryHistoryStore(config.historyRetentionSeconds, config.historyMaxEntries);
  const rateLimiter = dependencies.rateLimiter
    ?? new TokenBucketRateLimiter(config.rateLimitRequestsPerMinute, config.rateLimitMaxSources);
  const metrics = dependencies.metrics ?? new GatewayMetrics(nowSeconds());
  const circuitBreaker = new FeishuCircuitBreaker(
    config.feishuCircuitFailureThreshold,
    config.feishuCircuitCooldownSeconds,
  );
  const isReady = dependencies.isReady ?? (() => true);
  const testDeliveryAttempts = new Map<string, number>();

  const eventHash = (identity: string): string => createHash("sha256").update(identity).digest("hex");
  const recordHistory = (
    requestId: string,
    source: string,
    adapter: DeliveryAdapter,
    status: DeliveryStatus,
    identity: string,
    occurredAt: number,
  ): void => {
    try {
      deliveryHistory.record({
        requestId,
        source,
        adapter,
        status,
        eventHash: eventHash(identity),
        occurredAt,
      });
    } catch {
      console.error(JSON.stringify({ level: "error", event: "history_record_failed", requestId }));
    }
  };

  const trackDelivery = async (
    requestId: string,
    source: string,
    adapter: DeliveryAdapter,
    identity: string,
    occurredAt: number,
    task: () => Promise<"delivered" | "duplicate">,
  ): Promise<"delivered" | "duplicate"> => {
    try {
      const outcome = await task();
      recordHistory(requestId, source, adapter, outcome, identity, occurredAt);
      metrics.recordDelivery(adapter, outcome);
      return outcome;
    } catch (error) {
      const status = error instanceof RateLimitError ? "rate_limited" : "failed";
      recordHistory(requestId, source, adapter, status, identity, occurredAt);
      metrics.recordDelivery(adapter, status);
      throw error;
    }
  };

  const enforceRateLimit = (source: string, now: number): void => {
    const result = rateLimiter.take(source, now);
    if (!result.allowed) throw new RateLimitError(result.retryAfterSeconds ?? 1);
  };

  const deliverToFeishu = async (
    routeId: string,
    alert: AlertMessage,
    now: number,
    target?: FeishuTarget,
  ): Promise<void> => {
    try {
      await circuitBreaker.execute(routeId, now, async () => {
        const startedAt = Date.now();
        try {
          await sendToFeishu(alert, config, fetchImpl, now, target);
          metrics.recordFeishuRequest("success", Date.now() - startedAt);
        } catch (error) {
          metrics.recordFeishuRequest(
            error instanceof DeliveryError ? error.kind : "network_error",
            Date.now() - startedAt,
          );
          throw error;
        }
      });
    } catch (error) {
      if (error instanceof CircuitOpenError) metrics.recordCircuitRejection();
      throw error;
    }
  };

  return createServer(async (request, response) => {
    const requestId = randomUUID();
    const requestUrl = new URL(request.url ?? "/", "http://localhost");
    if (request.method === "GET" && requestUrl.pathname === "/health/live") {
      json(response, 200, { status: "ok", version: SERVICE_VERSION });
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/health/ready") {
      if (!isReady()) {
        json(response, 503, { status: "draining" }, undefined, { "Retry-After": "1" });
        return;
      }
      json(response, 200, {
        status: "ready",
        version: SERVICE_VERSION,
        feishu: "configured",
        genericEndpoint: config.genericWebhookSecret || config.genericSources.size > 0 ? "enabled" : "disabled",
        alertmanagerAdapter: config.genericSources.size > 0 ? "enabled" : "disabled",
        grafanaAdapter: config.genericSources.size > 0 ? "enabled" : "disabled",
        sentryAdapter: config.genericSources.size > 0 ? "enabled" : "disabled",
        deliveryHistoryApi: config.adminApiToken ? "enabled" : "disabled",
        metricsApi: config.metricsApiToken ? "enabled" : "disabled",
        testDeliveryApi: config.testApiToken ? "enabled" : "disabled",
        rateLimit: config.rateLimitRequestsPerMinute > 0 ? "enabled" : "disabled",
        feishuCircuitBreaker: config.feishuCircuitFailureThreshold > 0 ? "enabled" : "disabled",
        sourceRoutes: config.genericSources.size,
        feishuRoutes: config.feishuRoutes.size + 1,
      });
      return;
    }
    if (!isReady()) {
      json(response, 503, { error: "service_draining", requestId }, requestId, { "Retry-After": "1" });
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/metrics") {
      if (!config.metricsApiToken) {
        json(response, 404, { error: "not_found" }, requestId);
        return;
      }
      try {
        verifyBearerToken(request.headers, config.metricsApiToken);
        const now = nowSeconds();
        text(
          response,
          200,
          metrics.render(now, rateLimiter.activeSources(now), circuitBreaker.openRoutes(now)),
          "text/plain; version=0.0.4; charset=utf-8",
        );
      } catch (error) {
        if (error instanceof RequestError) {
          json(response, error.status, { error: error.message, requestId }, requestId);
          return;
        }
        json(response, 500, { error: "metrics_render_failed", requestId }, requestId);
      }
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/v1/admin/deliveries") {
      if (!config.adminApiToken) {
        json(response, 404, { error: "not_found" }, requestId);
        return;
      }
      try {
        verifyBearerToken(request.headers, config.adminApiToken);
        const page = deliveryHistory.list(parseDeliveryHistoryQuery(requestUrl));
        json(response, 200, page, requestId);
      } catch (error) {
        if (error instanceof RequestError) {
          json(response, error.status, { error: error.message, requestId }, requestId);
          return;
        }
        console.error(JSON.stringify({ level: "error", event: "history_query_failed", requestId }));
        json(response, 500, { error: "history_query_failed", requestId }, requestId);
      }
      return;
    }
    if (request.method === "POST" && requestUrl.pathname === "/api/v1/admin/test-delivery") {
      if (!config.testApiToken) {
        json(response, 404, { error: "not_found" }, requestId);
        return;
      }
      try {
        verifyBearerToken(request.headers, config.testApiToken);
        if (!request.headers["content-type"]?.toLowerCase().startsWith("application/json")) {
          throw new RequestError(415, "content_type_must_be_application_json");
        }
        const routeId = parseTestDeliveryRoute(await readBody(request));
        const target = routeId === "default" ? undefined : config.feishuRoutes.get(routeId);
        if (routeId !== "default" && !target) throw new RequestError(404, "route_not_found");
        const now = nowSeconds();
        const identity = "test-delivery";
        const lastAttempt = testDeliveryAttempts.get(routeId);
        if (lastAttempt !== undefined && now - lastAttempt < config.testDeliveryCooldownSeconds) {
          const retryAfterSeconds = Math.max(1, lastAttempt + config.testDeliveryCooldownSeconds - now);
          recordHistory(requestId, "admin-test", "test", "rate_limited", identity, now);
          metrics.recordDelivery("test", "rate_limited");
          json(
            response,
            429,
            { error: "测试投递仍在冷却时间内", requestId },
            requestId,
            { "Retry-After": String(retryAfterSeconds) },
          );
          return;
        }
        testDeliveryAttempts.set(routeId, now);
        await trackDelivery(requestId, "admin-test", "test", identity, now, async () => {
          await deliverToFeishu(routeId, {
            source: "admin-test",
            severity: "info",
            title: "飞书机器人测试",
            body: `server-reminder-feishu v${SERVICE_VERSION} 测试投递成功。\n此消息由受保护的管理接口触发。`,
            ts: now,
          }, now, target);
          return "delivered";
        });
        json(response, 200, { ok: true, requestId }, requestId);
      } catch (error) {
        if (error instanceof CircuitOpenError) {
          json(
            response,
            error.status,
            { error: "feishu_circuit_open", requestId },
            requestId,
            { "Retry-After": String(error.retryAfterSeconds) },
          );
          return;
        }
        if (error instanceof RequestError) {
          json(response, error.status, { error: error.message, requestId }, requestId);
          return;
        }
        const message = error instanceof Error ? error.message : "未知投递错误";
        console.error(JSON.stringify({ level: "error", event: "test_delivery_failed", requestId, message }));
        json(response, 502, { error: "feishu_delivery_failed", message, requestId }, requestId);
      }
      return;
    }
    const isServerSsl = requestUrl.pathname === "/api/v1/alerts/server-ssl";
    const isGenericRoot = requestUrl.pathname === "/api/v1/alerts";
    const genericSourceMatch = isServerSsl ? null : /^\/api\/v1\/alerts\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/.exec(requestUrl.pathname);
    const alertmanagerMatch = /^\/api\/v1\/adapters\/alertmanager\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/.exec(requestUrl.pathname);
    const grafanaMatch = /^\/api\/v1\/adapters\/grafana\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/.exec(requestUrl.pathname);
    const sentryMatch = /^\/api\/v1\/adapters\/sentry\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/.exec(requestUrl.pathname);
    const isAlertmanager = alertmanagerMatch !== null;
    const isGrafana = grafanaMatch !== null;
    const isSentry = sentryMatch !== null;
    const sourceId = genericSourceMatch?.[1] ?? alertmanagerMatch?.[1] ?? grafanaMatch?.[1] ?? sentryMatch?.[1];
    const sourceConfig = sourceId ? config.genericSources.get(sourceId) : undefined;
    const isGeneric = isGenericRoot || genericSourceMatch !== null;
    if (request.method !== "POST" || (!isServerSsl && !isGeneric && !isAlertmanager && !isGrafana && !isSentry)) {
      json(response, 404, { error: "not_found" });
      return;
    }
    if ((isGenericRoot && !config.genericWebhookSecret) || (sourceId && !sourceConfig)) {
      json(response, 404, { error: "not_found" }, requestId);
      return;
    }
    if (!request.headers["content-type"]?.toLowerCase().startsWith("application/json")) {
      json(response, 415, { error: "content_type_must_be_application_json" }, requestId);
      return;
    }

    try {
      const rawBody = await readBody(request);
      const now = nowSeconds();
      if (isServerSsl) {
        const signedTimestamp = verifyServerSslSignature(
          rawBody,
          request.headers,
          rotatedSecrets(config.serverSslWebhookSecret, config.serverSslWebhookPreviousSecret),
          config.webhookMaxClockSkewSeconds,
          now,
        );
        const input = parseServerSslAlert(rawBody, signedTimestamp);
        await trackDelivery(requestId, "server-ssl", "server-ssl", rawBody, now, async () => {
          enforceRateLimit("server-ssl", now);
          await deliverToFeishu("default", { ...input, source: "server-ssl", severity: "critical" }, now);
          return "delivered";
        });
        json(response, 200, { ok: true, requestId }, requestId);
        return;
      }

      if (isAlertmanager && sourceId && sourceConfig) {
        verifyBearerToken(request.headers, rotatedSecrets(sourceConfig.secret, sourceConfig.previousSecret));
        const alert = parseAlertmanagerWebhook(rawBody, sourceId, now);
        const target = sourceConfig.route === "default" ? undefined : config.feishuRoutes.get(sourceConfig.route);
        const outcome = await trackDelivery(
          requestId,
          alert.source,
          "alertmanager",
          alert.id,
          now,
          () => idempotency.deliver(
            `${alert.source}:alertmanager:${alert.id}`,
            now,
            async () => {
              enforceRateLimit(alert.source, now);
              await deliverToFeishu(sourceConfig.route, alert, now, target);
            },
            config.alertmanagerDedupSeconds,
          ),
        );
        json(response, 200, { ok: true, duplicate: outcome === "duplicate", requestId }, requestId);
        return;
      }

      if (isGrafana && sourceId && sourceConfig) {
        verifyGrafanaSignature(
          rawBody,
          request.headers,
          rotatedSecrets(sourceConfig.secret, sourceConfig.previousSecret),
          config.webhookMaxClockSkewSeconds,
          now,
        );
        const alert = parseGrafanaWebhook(rawBody, sourceId, now);
        const target = sourceConfig.route === "default" ? undefined : config.feishuRoutes.get(sourceConfig.route);
        const outcome = await trackDelivery(
          requestId,
          alert.source,
          "grafana",
          alert.id,
          now,
          () => idempotency.deliver(
            `${alert.source}:grafana:${alert.id}`,
            now,
            async () => {
              enforceRateLimit(alert.source, now);
              await deliverToFeishu(sourceConfig.route, alert, now, target);
            },
            config.grafanaDedupSeconds,
          ),
        );
        json(response, 200, { ok: true, duplicate: outcome === "duplicate", requestId }, requestId);
        return;
      }

      if (isSentry && sourceId && sourceConfig) {
        const resource = verifySentrySignature(
          rawBody,
          request.headers,
          rotatedSecrets(sourceConfig.secret, sourceConfig.previousSecret),
        );
        const alert = parseSentryWebhook(rawBody, sourceId, resource, now);
        const target = sourceConfig.route === "default" ? undefined : config.feishuRoutes.get(sourceConfig.route);
        const outcome = await trackDelivery(
          requestId,
          alert.source,
          "sentry",
          alert.id,
          now,
          () => idempotency.deliver(
            `${alert.source}:sentry:${alert.id}`,
            now,
            async () => {
              enforceRateLimit(alert.source, now);
              await deliverToFeishu(sourceConfig.route, alert, now, target);
            },
            config.sentryDedupSeconds,
          ),
        );
        json(response, 200, { ok: true, duplicate: outcome === "duplicate", requestId }, requestId);
        return;
      }

      const signedTimestamp = verifyGenericSignature(
        rawBody,
        request.headers,
        sourceConfig
          ? rotatedSecrets(sourceConfig.secret, sourceConfig.previousSecret)
          : rotatedSecrets(
            config.genericWebhookSecret as string,
            config.genericWebhookPreviousSecret,
          ),
        config.webhookMaxClockSkewSeconds,
        now,
      );
      const alert = parseGenericAlert(rawBody, signedTimestamp);
      if (sourceId && alert.source !== sourceId) {
        throw new RequestError(400, "请求路径来源与载荷 source 不一致");
      }
      const routeId = sourceConfig?.route ?? "default";
      const target = routeId === "default" ? undefined : config.feishuRoutes.get(routeId);
      const outcome = await trackDelivery(
        requestId,
        alert.source,
        "generic",
        alert.id,
        now,
        () => idempotency.deliver(
          `${alert.source}:${alert.id}`,
          now,
          async () => {
            enforceRateLimit(alert.source, now);
            await deliverToFeishu(routeId, alert, now, target);
          },
        ),
      );
      json(response, 200, { ok: true, duplicate: outcome === "duplicate", requestId }, requestId);
    } catch (error) {
      if (error instanceof CircuitOpenError) {
        json(
          response,
          error.status,
          { error: "feishu_circuit_open", requestId },
          requestId,
          { "Retry-After": String(error.retryAfterSeconds) },
        );
        return;
      }
      if (error instanceof RateLimitError) {
        json(
          response,
          error.status,
          { error: error.message, requestId },
          requestId,
          { "Retry-After": String(error.retryAfterSeconds) },
        );
        return;
      }
      if (error instanceof RequestError) {
        json(response, error.status, { error: error.message, requestId }, requestId);
        return;
      }
      const message = error instanceof Error ? error.message : "未知投递错误";
      console.error(JSON.stringify({ level: "error", event: "delivery_failed", requestId, message }));
      json(response, 502, { error: "feishu_delivery_failed", message, requestId }, requestId);
    }
  });
}
