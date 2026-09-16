import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { RequestError } from "./signature.js";
import type { AlertSeverity, GenericAlert } from "./types.js";

type JsonObject = Record<string, unknown>;

export const SENTRY_ALERT_RESOURCES = ["issue", "error", "event_alert", "metric_alert"] as const;
export type SentryAlertResource = (typeof SENTRY_ALERT_RESOURCES)[number];

function object(value: unknown, field: string): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new RequestError(400, `${field} 必须是 JSON 对象`);
  }
  return value as JsonObject;
}

function optionalObject(value: unknown): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : undefined;
}

function string(value: unknown, maxLength = 2_048): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength ? value : undefined;
}

function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`;
}

function safeHttpUrl(value: unknown): string | undefined {
  const raw = string(value);
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

function requiredHeader(headers: IncomingHttpHeaders, name: string): string {
  const value = headers[name];
  if (typeof value !== "string" || !value) throw new RequestError(401, `缺少 ${name} 请求头`);
  return value;
}

export function verifySentrySignature(
  rawBody: string,
  headers: IncomingHttpHeaders,
  secret: string,
): SentryAlertResource {
  const signatureRaw = requiredHeader(headers, "sentry-hook-signature");
  if (!/^[0-9a-f]{64}$/i.test(signatureRaw)) throw new RequestError(401, "Sentry 签名格式无效");
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  const supplied = Buffer.from(signatureRaw, "hex");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    throw new RequestError(401, "Sentry 签名无效");
  }

  const resource = requiredHeader(headers, "sentry-hook-resource").toLowerCase();
  if (!SENTRY_ALERT_RESOURCES.includes(resource as SentryAlertResource)) {
    throw new RequestError(400, "Sentry Webhook 资源类型不受支持");
  }
  return resource as SentryAlertResource;
}

function entityFor(data: JsonObject, resource: SentryAlertResource): JsonObject {
  const value = resource === "issue"
    ? data.issue
    : resource === "error"
      ? data.error
      : resource === "metric_alert"
        ? data.metric_alert
        : data.event ?? data.issue;
  return object(value, `data.${resource}`);
}

function projectName(entity: JsonObject): string | undefined {
  const project = optionalObject(entity.project);
  return string(project?.slug, 200)
    ?? string(project?.name, 200)
    ?? string(entity.project_slug, 200)
    ?? string(entity.project_name, 200)
    ?? string(entity.project_id, 200);
}

function severityFor(action: string, entity: JsonObject): AlertSeverity {
  if (action === "resolved" || action === "archived") return "success";
  const level = (string(entity.level, 40) ?? action).toLowerCase();
  if (level === "fatal" || level === "error" || level === "critical") return "critical";
  if (level === "warning" || level === "warn") return "warning";
  return "info";
}

function actionLabel(action: string): string {
  switch (action) {
    case "created": return "新错误";
    case "triggered": return "告警触发";
    case "critical": return "严重告警";
    case "warning": return "警告";
    case "resolved": return "已解决";
    case "archived": return "已归档";
    case "assigned": return "已分派";
    default: return "状态更新";
  }
}

function entityId(entity: JsonObject): string | undefined {
  for (const value of [entity.shortId, entity.short_id, entity.event_id, entity.issue_id, entity.id]) {
    if (typeof value === "string" || typeof value === "number") return truncate(String(value), 200);
  }
  return undefined;
}

export function parseSentryWebhook(
  rawBody: string,
  source: string,
  resource: SentryAlertResource,
  nowSeconds: number,
): GenericAlert {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new RequestError(400, "请求体不是合法 JSON");
  }
  const payload = object(parsed, "请求体");
  const action = string(payload.action, 80);
  if (!action) throw new RequestError(400, "Sentry action 无效");
  const data = object(payload.data, "data");
  const entity = entityFor(data, resource);
  const descriptionTitle = string(data.description_title, 500);
  const title = string(entity.title, 500)
    ?? string(entity.message, 500)
    ?? descriptionTitle
    ?? "未命名事件";
  const label = actionLabel(action.toLowerCase());
  const idValue = entityId(entity);
  const id = createHash("sha256")
    .update(JSON.stringify([resource, action.toLowerCase(), idValue ?? rawBody]))
    .digest("hex")
    .slice(0, 40);

  const lines = [
    `状态：${label}`,
    `资源：${resource}`,
  ];
  const project = projectName(entity);
  if (project) lines.push(`项目：${project}`);
  const environment = string(entity.environment, 200);
  if (environment) lines.push(`环境：${environment}`);
  if (idValue) lines.push(`事件：${idValue}`);
  const culprit = string(entity.culprit, 500);
  if (culprit) lines.push(`位置：${truncate(culprit, 500)}`);
  const description = string(data.description_text, 2_000) ?? string(entity.message, 2_000);
  if (description && description !== title) lines.push(`详情：${truncate(description, 1_000)}`);
  const url = safeHttpUrl(entity.web_url) ?? safeHttpUrl(entity.permalink) ?? safeHttpUrl(entity.url);
  if (url) lines.push(`Sentry：${url}`);

  return {
    id,
    source,
    severity: severityFor(action.toLowerCase(), entity),
    title: truncate(`Sentry ${label}：${title}`, 200),
    body: truncate(lines.join("\n"), 10_000),
    ts: nowSeconds,
  };
}
