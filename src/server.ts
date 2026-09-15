import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { sendToFeishu } from "./feishu.js";
import { parseGenericAlert, verifyGenericSignature } from "./generic.js";
import { MemoryIdempotencyStore, type IdempotencyStore } from "./idempotency.js";
import { parseServerSslAlert, verifyServerSslSignature } from "./server-ssl.js";
import { RequestError } from "./signature.js";
import type { GatewayConfig } from "./types.js";

const MAX_BODY_BYTES = 64 * 1024;

interface Dependencies {
  fetchImpl?: typeof fetch;
  nowSeconds?: () => number;
  idempotencyStore?: IdempotencyStore;
}

function json(response: ServerResponse, status: number, value: unknown, requestId?: string): void {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    ...(requestId ? { "X-Request-Id": requestId } : {}),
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

  return createServer(async (request, response) => {
    const requestId = randomUUID();
    const requestUrl = new URL(request.url ?? "/", "http://localhost");
    if (request.method === "GET" && requestUrl.pathname === "/health/live") {
      json(response, 200, { status: "ok" });
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/health/ready") {
      json(response, 200, {
        status: "ready",
        feishu: "configured",
        genericEndpoint: config.genericWebhookSecret ? "enabled" : "disabled",
      });
      return;
    }
    const isServerSsl = requestUrl.pathname === "/api/v1/alerts/server-ssl";
    const isGeneric = requestUrl.pathname === "/api/v1/alerts";
    if (request.method !== "POST" || (!isServerSsl && !isGeneric)) {
      json(response, 404, { error: "not_found" });
      return;
    }
    if (isGeneric && !config.genericWebhookSecret) {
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
          config.serverSslWebhookSecret,
          config.webhookMaxClockSkewSeconds,
          now,
        );
        const input = parseServerSslAlert(rawBody, signedTimestamp);
        await sendToFeishu({ ...input, source: "server-ssl", severity: "critical" }, config, fetchImpl, now);
        json(response, 200, { ok: true, requestId }, requestId);
        return;
      }

      const signedTimestamp = verifyGenericSignature(
        rawBody,
        request.headers,
        config.genericWebhookSecret as string,
        config.webhookMaxClockSkewSeconds,
        now,
      );
      const alert = parseGenericAlert(rawBody, signedTimestamp);
      const outcome = await idempotency.deliver(
        `${alert.source}:${alert.id}`,
        now,
        () => sendToFeishu(alert, config, fetchImpl, now),
      );
      json(response, 200, { ok: true, duplicate: outcome === "duplicate", requestId }, requestId);
    } catch (error) {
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
