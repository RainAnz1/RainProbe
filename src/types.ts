export interface GatewayConfig {
  host: string;
  port: number;
  timeZone: string;
  serverSslWebhookSecret: string;
  webhookMaxClockSkewSeconds: number;
  feishuWebhookUrl: string;
  feishuSecret?: string;
  feishuTimeoutMs: number;
}

export interface ServerSslAlert {
  title: string;
  body: string;
  ts: number;
}

export interface FeishuResponse {
  code?: number;
  msg?: string;
  StatusCode?: number;
  StatusMessage?: string;
}

