import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import type { ServerSslAlert } from "./types.js";

const SIGNATURE_PREFIX = "sha256=";
const HEX_64 = /^[0-9a-f]{64}$/i;

export class RequestError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function singleHeader(headers: IncomingHttpHeaders, name: string): string {
  const value = headers[name];
  if (typeof value !== "string" || !value) {
    throw new RequestError(401, `缺少 ${name} 请求头`);
  }
  return value;
}

export function verifyServerSslSignature(
  rawBody: string,
  headers: IncomingHttpHeaders,
  secret: string,
  maxClockSkewSeconds: number,
  nowSeconds = Math.floor(Date.now() / 1000),
): number {
  const timestampRaw = singleHeader(headers, "x-server-ssl-timestamp");
  const signatureRaw = singleHeader(headers, "x-server-ssl-signature");
  if (!/^\d{10}$/.test(timestampRaw)) throw new RequestError(401, "Webhook 时间戳格式无效");

  const timestamp = Number(timestampRaw);
  if (Math.abs(nowSeconds - timestamp) > maxClockSkewSeconds) {
    throw new RequestError(401, "Webhook 请求已过期");
  }

  if (!signatureRaw.startsWith(SIGNATURE_PREFIX)) {
    throw new RequestError(401, "Webhook 签名格式无效");
  }
  const suppliedHex = signatureRaw.slice(SIGNATURE_PREFIX.length);
  if (!HEX_64.test(suppliedHex)) throw new RequestError(401, "Webhook 签名格式无效");

  const expectedHex = createHmac("sha256", secret)
    .update(`${timestampRaw}.${rawBody}`)
    .digest("hex");
  const supplied = Buffer.from(suppliedHex, "hex");
  const expected = Buffer.from(expectedHex, "hex");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    throw new RequestError(401, "Webhook 签名无效");
  }
  return timestamp;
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

