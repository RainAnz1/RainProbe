import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { sendToFeishu } from "./feishu.js";
import { parseServerSslAlert, RequestError, verifyServerSslSignature } from "./server-ssl.js";
import type { GatewayConfig } from "./types.js";

const MAX_BODY_BYTES = 64 * 1024;

interface Dependencies {
  fetchImpl?: typeof fetch;
  nowSeconds?: () => number;
}

function json(response: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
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

  return createServer(async (request, response) => {
    const requestUrl = new URL(request.url ?? "/", "http://localhost");
    if (request.method === "GET" && requestUrl.pathname === "/health/live") {
      json(response, 200, { status: "ok" });
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/health/ready") {
      json(response, 200, { status: "ready", feishu: "configured" });
      return;
    }
    if (request.method !== "POST" || requestUrl.pathname !== "/api/v1/alerts/server-ssl") {
      json(response, 404, { error: "not_found" });
      return;
    }
    if (!request.headers["content-type"]?.toLowerCase().startsWith("application/json")) {
      json(response, 415, { error: "content_type_must_be_application_json" });
      return;
    }

    try {
      const rawBody = await readBody(request);
      const now = nowSeconds();
      const signedTimestamp = verifyServerSslSignature(
        rawBody,
        request.headers,
        config.serverSslWebhookSecret,
        config.webhookMaxClockSkewSeconds,
        now,
      );
      const alert = parseServerSslAlert(rawBody, signedTimestamp);
      await sendToFeishu(alert, config, fetchImpl, now);
      json(response, 200, { ok: true });
    } catch (error) {
      if (error instanceof RequestError) {
        json(response, error.status, { error: error.message });
        return;
      }
      const message = error instanceof Error ? error.message : "未知投递错误";
      console.error(`[delivery] ${message}`);
      json(response, 502, { error: "feishu_delivery_failed", message });
    }
  });
}

