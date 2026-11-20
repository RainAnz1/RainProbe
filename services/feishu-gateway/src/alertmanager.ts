import { createHash } from "node:crypto";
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

export function parseAlertmanagerWebhook(rawBody: string, source: string, nowSeconds: number): GenericAlert {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new RequestError(400, "请求体不是合法 JSON");
  }
  const payload = object(parsed, "请求体");
  if (payload.status !== "firing" && payload.status !== "resolved") {
    throw new RequestError(400, "Alertmanager status 必须是 firing 或 resolved");
  }
  if (typeof payload.groupKey !== "string" || payload.groupKey.length < 1 || payload.groupKey.length > 4_096) {
    throw new RequestError(400, "Alertmanager groupKey 无效");
  }
  if (!Array.isArray(payload.alerts) || payload.alerts.length < 1) {
    throw new RequestError(400, "Alertmanager alerts 必须是非空数组");
  }

  const alerts = payload.alerts.map((value, index) => object(value, `alerts[${index}]`));
  const commonLabels = stringMap(payload.commonLabels);
  const commonAnnotations = stringMap(payload.commonAnnotations);
  const firstLabels = stringMap(alerts[0]?.labels);
  const alertName = commonLabels.alertname || firstLabels.alertname || "未命名告警";
  const severity = severityFor(payload.status, commonLabels.severity || firstLabels.severity);
  const stateLabel = payload.status === "resolved" ? "已恢复" : "告警触发";

  const fingerprints = alerts.map((alert) => {
    if (typeof alert.fingerprint === "string" && alert.fingerprint) return alert.fingerprint;
    return JSON.stringify({ labels: stringMap(alert.labels), startsAt: alert.startsAt });
  }).sort();
  const id = createHash("sha256")
    .update(JSON.stringify([payload.groupKey, payload.status, fingerprints]))
    .digest("hex")
    .slice(0, 40);

  const lines = [
    `状态：${stateLabel}`,
    `告警数量：${alerts.length}`,
  ];
  const commonSummary = commonAnnotations.summary || commonAnnotations.description;
  if (commonSummary) lines.push(`摘要：${truncate(commonSummary, 500)}`);

  for (const alert of alerts.slice(0, 10)) {
    const labels = stringMap(alert.labels);
    const annotations = stringMap(alert.annotations);
    const name = labels.alertname || alertName;
    const instance = labels.instance || labels.job || "未知实例";
    const summary = annotations.summary || annotations.description;
    lines.push(`• ${truncate(name, 120)} · ${truncate(instance, 160)}${summary ? `\n  ${truncate(summary, 500)}` : ""}`);
  }
  if (alerts.length > 10) lines.push(`另有 ${alerts.length - 10} 条告警未在卡片中展开`);
  if (typeof payload.truncatedAlerts === "number" && payload.truncatedAlerts > 0) {
    lines.push(`Alertmanager 另截断了 ${payload.truncatedAlerts} 条告警`);
  }

  return {
    id,
    source,
    severity,
    title: truncate(`Alertmanager ${stateLabel}：${alertName}`, 200),
    body: truncate(lines.join("\n"), 10_000),
    ts: nowSeconds,
  };
}

