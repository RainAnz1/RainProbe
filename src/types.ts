export interface GatewayConfig {
  host: string;
  port: number;
  timeZone: string;
  dataDir: string;
  serverSslWebhookSecret: string;
  genericWebhookSecret?: string;
  webhookMaxClockSkewSeconds: number;
  idempotencyTtlSeconds: number;
  idempotencyMaxEntries: number;
  feishuWebhookUrl: string;
  feishuSecret?: string;
  feishuTimeoutMs: number;
}

export const ALERT_SEVERITIES = ["info", "success", "warning", "critical"] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];

export interface AlertMessage {
  source: string;
  severity: AlertSeverity;
  title: string;
  body: string;
  ts: number;
}

export interface ServerSslAlert {
  title: string;
  body: string;
  ts: number;
}

export interface GenericAlert extends AlertMessage {
  id: string;
}

export interface FeishuResponse {
  code?: number;
  msg?: string;
  StatusCode?: number;
  StatusMessage?: string;
}
