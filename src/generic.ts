import type { IncomingHttpHeaders } from "node:http";
import { RequestError, verifyHmacSignature, type SecretCandidates } from "./signature.js";
import { ALERT_SEVERITIES, type GenericAlert } from "./types.js";

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export function verifyGenericSignature(
  rawBody: string,
  headers: IncomingHttpHeaders,
  secret: SecretCandidates,
  maxClockSkewSeconds: number,
  nowSeconds = Math.floor(Date.now() / 1000),
): number {
  return verifyHmacSignature(rawBody, headers, secret, {
    timestampHeader: "x-alert-timestamp",
    signatureHeader: "x-alert-signature",
    maxClockSkewSeconds,
    nowSeconds,
  });
}

export function parseGenericAlert(rawBody: string, signedTimestamp: number): GenericAlert {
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
  if (typeof input.id !== "string" || !SAFE_ID.test(input.id)) {
    throw new RequestError(400, "id 必须是 1-128 位安全标识符");
  }
  if (typeof input.source !== "string" || !SAFE_ID.test(input.source)) {
    throw new RequestError(400, "source 必须是 1-128 位安全标识符");
  }
  if (typeof input.severity !== "string" || !ALERT_SEVERITIES.includes(input.severity as never)) {
    throw new RequestError(400, "severity 必须是 info、success、warning 或 critical");
  }
  if (typeof input.title !== "string" || input.title.trim().length < 1 || input.title.length > 200) {
    throw new RequestError(400, "title 必须是 1-200 个字符");
  }
  if (typeof input.body !== "string" || input.body.trim().length < 1 || input.body.length > 10_000) {
    throw new RequestError(400, "body 必须是 1-10000 个字符");
  }
  if (typeof input.ts !== "number" || !Number.isInteger(input.ts) || input.ts !== signedTimestamp) {
    throw new RequestError(400, "ts 必须与签名时间戳一致");
  }

  return {
    id: input.id,
    source: input.source,
    severity: input.severity as GenericAlert["severity"],
    title: input.title,
    body: input.body,
    ts: input.ts,
  };
}
