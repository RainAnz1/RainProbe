import type { GatewayConfig } from "./types.js";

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

export function loadConfig(): GatewayConfig {
  const serverSslWebhookSecret = required("SERVER_SSL_WEBHOOK_SECRET");
  if (Buffer.byteLength(serverSslWebhookSecret, "utf8") < 32) {
    throw new Error("SERVER_SSL_WEBHOOK_SECRET 至少需要 32 字节");
  }

  const feishuSecret = process.env.FEISHU_SECRET?.trim();
  return {
    host: process.env.HOST?.trim() || "0.0.0.0",
    port: integer("PORT", 3000, 1, 65_535),
    timeZone: process.env.TZ?.trim() || "Asia/Shanghai",
    serverSslWebhookSecret,
    webhookMaxClockSkewSeconds: integer("WEBHOOK_MAX_CLOCK_SKEW_SECONDS", 300, 1, 3_600),
    feishuWebhookUrl: httpUrl("FEISHU_WEBHOOK_URL"),
    ...(feishuSecret ? { feishuSecret } : {}),
    feishuTimeoutMs: integer("FEISHU_TIMEOUT_MS", 10_000, 100, 60_000),
  };
}

