import type { IncomingHttpHeaders } from "node:http";
import { RequestError, verifyHmacSignature, type SecretCandidates } from "./signature.js";
import type { ServerSslAlert } from "./types.js";

export function verifyServerSslSignature(
  rawBody: string,
  headers: IncomingHttpHeaders,
  secret: SecretCandidates,
  maxClockSkewSeconds: number,
  nowSeconds = Math.floor(Date.now() / 1000),
): number {
  return verifyHmacSignature(rawBody, headers, secret, {
    timestampHeader: "x-server-ssl-timestamp",
    signatureHeader: "x-server-ssl-signature",
    maxClockSkewSeconds,
    nowSeconds,
  });
}

export function parseServerSslAlert(rawBody: string, signedTimestamp: number): ServerSslAlert {
  let value: unknown;
  try {
    value = JSON.parse(rawBody);
  } catch {
    throw new RequestError(400, "请求体不是合法 JSON");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new RequestError(400, "请求体必须是 JSON 对象");
  }

  const input = value as Record<string, unknown>;
  if (typeof input.title !== "string" || input.title.trim().length < 1 || input.title.length > 200) {
    throw new RequestError(400, "title 必须是 1-200 个字符");
  }
  if (typeof input.body !== "string" || input.body.trim().length < 1 || input.body.length > 10_000) {
    throw new RequestError(400, "body 必须是 1-10000 个字符");
  }
  if (typeof input.ts !== "number" || !Number.isInteger(input.ts) || input.ts !== signedTimestamp) {
    throw new RequestError(400, "ts 必须与签名时间戳一致");
  }
  return { title: input.title, body: input.body, ts: input.ts };
}
