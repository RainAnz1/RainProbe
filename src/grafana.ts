import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { RequestError } from "./signature.js";
import type { AlertSeverity, GenericAlert } from "./types.js";

type JsonObject = Record<string, unknown>;

function object(value: unknown, field: string): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new RequestError(400, `${field} 必须是 JSON 对象`);
  }
  return value as JsonObject;
}

function stringMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as JsonObject).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`;
}

function severityFor(status: string, label: string | undefined): AlertSeverity {
  if (status === "resolved") return "success";
  switch (label?.toLowerCase()) {
    case "critical":
    case "error":
    case "fatal":
      return "critical";
    case "warning":
    case "warn":
      return "warning";
    default:
      return "info";
  }
}

function safeHttpUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length < 1 || value.length > 2_048) return undefined;
  try {
    const url = new URL(value);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

function valuesSummary(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as JsonObject)
    .filter((entry) => typeof entry[1] === "number" || typeof entry[1] === "string")
    .slice(0, 5)
    .map(([key, item]) => `${truncate(key, 40)}=${truncate(String(item), 80)}`);
  return entries.length > 0 ? entries.join(", ") : undefined;
}

function requiredHeader(headers: IncomingHttpHeaders, name: string): string {
  const value = headers[name];
  if (typeof value !== "string" || !value) throw new RequestError(401, `缺少 ${name} 请求头`);
  return value;
}

export function verifyGrafanaSignature(
  rawBody: string,
  headers: IncomingHttpHeaders,
  secret: string,
  maxClockSkewSeconds: number,
  nowSeconds = Math.floor(Date.now() / 1000),
): number {
  const timestampRaw = requiredHeader(headers, "x-grafana-alerting-signature-timestamp");
  const signatureRaw = requiredHeader(headers, "x-grafana-alerting-signature");
  if (!/^\d{10}$/.test(timestampRaw)) throw new RequestError(401, "Grafana 时间戳格式无效");
  const timestamp = Number(timestampRaw);
  if (Math.abs(nowSeconds - timestamp) > maxClockSkewSeconds) {
    throw new RequestError(401, "Grafana Webhook 请求已过期");
  }
  if (!/^[0-9a-f]{64}$/i.test(signatureRaw)) throw new RequestError(401, "Grafana 签名格式无效");

  const expected = createHmac("sha256", secret)
    .update(`${timestampRaw}:${rawBody}`)
    .digest();
  const supplied = Buffer.from(signatureRaw, "hex");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    throw new RequestError(401, "Grafana 签名无效");
  }
  return timestamp;
}

export function parseGrafanaWebhook(rawBody: string, source: string, nowSeconds: number): GenericAlert {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new RequestError(400, "请求体不是合法 JSON");
  }
  const payload = object(parsed, "请求体");
  if (payload.status !== "firing" && payload.status !== "resolved") {
    throw new RequestError(400, "Grafana status 必须是 firing 或 resolved");
  }
  if (typeof payload.groupKey !== "string" || payload.groupKey.length < 1 || payload.groupKey.length > 4_096) {
    throw new RequestError(400, "Grafana groupKey 无效");
  }
  if (!Array.isArray(payload.alerts) || payload.alerts.length < 1 || payload.alerts.length > 1_000) {
    throw new RequestError(400, "Grafana alerts 必须是包含 1-1000 项的数组");
  }

  const alerts = payload.alerts.map((value, index) => object(value, `alerts[${index}]`));
  const commonLabels = stringMap(payload.commonLabels);
  const commonAnnotations = stringMap(payload.commonAnnotations);
  const firstLabels = stringMap(alerts[0]?.labels);
  const alertName = commonLabels.alertname || firstLabels.alertname || "未命名告警";
  const status = payload.status;
  const stateLabel = status === "resolved" ? "已恢复" : "告警触发";
  const severity = severityFor(status, commonLabels.severity || firstLabels.severity);

  const fingerprints = alerts.map((alert) => {
    if (typeof alert.fingerprint === "string" && alert.fingerprint) return alert.fingerprint;
    return JSON.stringify({ labels: stringMap(alert.labels), startsAt: alert.startsAt });
  }).sort();
  const id = createHash("sha256")
    .update(JSON.stringify([payload.groupKey, status, fingerprints]))
    .digest("hex")
    .slice(0, 40);

  const lines = [`状态：${stateLabel}`, `告警数量：${alerts.length}`];
  if (typeof payload.receiver === "string" && payload.receiver) {
    lines.push(`联系点：${truncate(payload.receiver, 120)}`);
  }
  const commonSummary = commonAnnotations.summary || commonAnnotations.description;
  if (commonSummary) lines.push(`摘要：${truncate(commonSummary, 500)}`);

  for (const alert of alerts.slice(0, 10)) {
    const labels = stringMap(alert.labels);
    const annotations = stringMap(alert.annotations);
    const name = labels.alertname || alertName;
    const instance = labels.instance || labels.grafana_folder || labels.folder || "Grafana";
    const summary = annotations.summary || annotations.description;
    lines.push(`• ${truncate(name, 120)} · ${truncate(instance, 160)}${summary ? `\n  ${truncate(summary, 500)}` : ""}`);
    const values = valuesSummary(alert.values);
    if (values) lines.push(`  当前值：${values}`);
    const dashboardUrl = safeHttpUrl(alert.dashboardURL);
    const panelUrl = safeHttpUrl(alert.panelURL);
    const silenceUrl = safeHttpUrl(alert.silenceURL);
    const generatorUrl = safeHttpUrl(alert.generatorURL);
    if (dashboardUrl) lines.push(`  仪表盘：${dashboardUrl}`);
    if (panelUrl) lines.push(`  面板：${panelUrl}`);
    if (silenceUrl && status === "firing") lines.push(`  静默：${silenceUrl}`);
    if (!dashboardUrl && !panelUrl && generatorUrl) lines.push(`  规则：${generatorUrl}`);
  }
  if (alerts.length > 10) lines.push(`另有 ${alerts.length - 10} 条告警未在卡片中展开`);
  if (typeof payload.truncatedAlerts === "number" && payload.truncatedAlerts > 0) {
    lines.push(`Grafana 另截断了 ${Math.floor(payload.truncatedAlerts)} 条告警`);
  }

  return {
    id,
    source,
    severity,
    title: truncate(`Grafana ${stateLabel}：${alertName}`, 200),
    body: truncate(lines.join("\n"), 10_000),
    ts: nowSeconds,
  };
}
