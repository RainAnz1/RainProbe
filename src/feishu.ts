import { createHmac } from "node:crypto";
import type { AlertMessage, FeishuResponse, FeishuTarget, GatewayConfig } from "./types.js";

export const FEISHU_REQUEST_OUTCOMES = [
  "success",
  "timeout",
  "network_error",
  "http_error",
  "invalid_response",
  "business_error",
] as const;
export type FeishuRequestOutcome = (typeof FEISHU_REQUEST_OUTCOMES)[number];

export class DeliveryError extends Error {
  constructor(
    public readonly kind: Exclude<FeishuRequestOutcome, "success">,
    message: string,
  ) {
    super(message);
  }
}

const CARD_TEMPLATES = {
  info: "blue",
  success: "green",
  warning: "orange",
  critical: "red",
} as const;

function defaultTarget(config: GatewayConfig): FeishuTarget {
  return {
    webhookUrl: config.feishuWebhookUrl,
    ...(config.feishuSecret ? { secret: config.feishuSecret } : {}),
  };
}

export function buildFeishuPayload(
  alert: AlertMessage,
  config: GatewayConfig,
  nowSeconds: number,
  target: FeishuTarget = defaultTarget(config),
) {
  const payload: Record<string, unknown> = {
    msg_type: "interactive",
    card: {
      header: {
        title: { tag: "plain_text", content: alert.title },
        template: CARD_TEMPLATES[alert.severity],
      },
      elements: [
        { tag: "div", text: { tag: "plain_text", content: alert.body } },
        { tag: "hr" },
        {
          tag: "note",
          elements: [
            {
              tag: "plain_text",
              content: `${alert.source} · ${new Date(alert.ts * 1000).toLocaleString("zh-CN", {
                hour12: false,
                timeZone: config.timeZone,
              })}`,
            },
          ],
        },
      ],
    },
  };

  if (target.secret) {
    const timestamp = String(nowSeconds);
    payload.timestamp = timestamp;
    payload.sign = createHmac("sha256", `${timestamp}\n${target.secret}`)
      .update("")
      .digest("base64");
  }
  return payload;
}

function redact(message: string): string {
  return message.replace(/https?:\/\/\S+/gi, "[REDACTED]").slice(0, 500);
}

export async function sendToFeishu(
  alert: AlertMessage,
  config: GatewayConfig,
  fetchImpl: typeof fetch = fetch,
  nowSeconds = Math.floor(Date.now() / 1000),
  target: FeishuTarget = defaultTarget(config),
): Promise<void> {
  let response: Response;
  try {
    response = await fetchImpl(target.webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildFeishuPayload(alert, config, nowSeconds, target)),
      signal: AbortSignal.timeout(config.feishuTimeoutMs),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new DeliveryError("timeout", "飞书请求超时");
    }
    throw new DeliveryError("network_error", `飞书网络错误: ${redact(message)}`);
  }

  if (!response.ok) throw new DeliveryError("http_error", `飞书 HTTP ${response.status}`);
  let result: FeishuResponse;
  try {
    result = (await response.json()) as FeishuResponse;
  } catch {
    throw new DeliveryError("invalid_response", "飞书响应不是合法 JSON");
  }

  const code = typeof result.code === "number" ? result.code : result.StatusCode;
  if (code !== 0) {
    const message = typeof result.msg === "string"
      ? result.msg
      : typeof result.StatusMessage === "string"
        ? result.StatusMessage
        : "未知业务错误";
    throw new DeliveryError("business_error", `飞书业务错误 ${code ?? "unknown"}: ${redact(message)}`);
  }
}
