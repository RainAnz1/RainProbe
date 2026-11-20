export interface GatewayConfig {
  host: string;
  port: number;
  timeZone: string;
  dataDir: string;
  shutdownDrainMs: number;
  shutdownGraceMs: number;
  serverSslWebhookSecret: string;
  serverSslWebhookPreviousSecret?: string;
  genericWebhookSecret?: string;
  genericWebhookPreviousSecret?: string;
  webhookMaxClockSkewSeconds: number;
  idempotencyTtlSeconds: number;
  idempotencyMaxEntries: number;
  alertmanagerDedupSeconds: number;
  grafanaDedupSeconds: number;
  sentryDedupSeconds: number;
  historyRetentionSeconds: number;
  historyMaxEntries: number;
  adminApiToken?: string;
  metricsApiToken?: string;
  testApiToken?: string;
  testDeliveryCooldownSeconds: number;
  rateLimitRequestsPerMinute: number;
  rateLimitMaxSources: number;
  feishuWebhookUrl: string;
  feishuSecret?: string;
  feishuRoutes: Map<string, FeishuTarget>;
  genericSources: Map<string, GenericSourceConfig>;
  feishuTimeoutMs: number;
  feishuCircuitFailureThreshold: number;
  feishuCircuitCooldownSeconds: number;
}

export interface FeishuTarget {
  webhookUrl: string;
  secret?: string;
}

export interface GenericSourceConfig {
  secret: string;
  previousSecret?: string;
  route: string;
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
