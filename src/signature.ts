import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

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

export type SecretCandidates = string | readonly string[];

function secrets(value: SecretCandidates): readonly string[] {
  return typeof value === "string" ? [value] : value;
}

export function matchesHmacSha256Hex(
  suppliedHex: string,
  candidates: SecretCandidates,
  signedContent: string,
): boolean {
  if (!HEX_64.test(suppliedHex)) return false;
  const supplied = Buffer.from(suppliedHex, "hex");
  let matched = false;
  for (const secret of secrets(candidates)) {
    const expected = createHmac("sha256", secret).update(signedContent).digest();
    if (supplied.length === expected.length) {
      matched = timingSafeEqual(supplied, expected) || matched;
    }
  }
  return matched;
}

function singleHeader(headers: IncomingHttpHeaders, name: string): string {
  const value = headers[name];
  if (typeof value !== "string" || !value) {
    throw new RequestError(401, `缺少 ${name} 请求头`);
  }
  return value;
}

interface SignatureOptions {
  timestampHeader: string;
  signatureHeader: string;
  maxClockSkewSeconds: number;
  nowSeconds?: number;
}

export function verifyHmacSignature(
  rawBody: string,
  headers: IncomingHttpHeaders,
  secret: SecretCandidates,
  options: SignatureOptions,
): number {
  const timestampRaw = singleHeader(headers, options.timestampHeader);
  const signatureRaw = singleHeader(headers, options.signatureHeader);
  if (!/^\d{10}$/.test(timestampRaw)) throw new RequestError(401, "Webhook 时间戳格式无效");

  const timestamp = Number(timestampRaw);
  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - timestamp) > options.maxClockSkewSeconds) {
    throw new RequestError(401, "Webhook 请求已过期");
  }

  if (!signatureRaw.startsWith(SIGNATURE_PREFIX)) {
    throw new RequestError(401, "Webhook 签名格式无效");
  }
  const suppliedHex = signatureRaw.slice(SIGNATURE_PREFIX.length);
  if (!HEX_64.test(suppliedHex)) throw new RequestError(401, "Webhook 签名格式无效");

  if (!matchesHmacSha256Hex(suppliedHex, secret, `${timestampRaw}.${rawBody}`)) {
    throw new RequestError(401, "Webhook 签名无效");
  }
  return timestamp;
}

export function verifyBearerToken(headers: IncomingHttpHeaders, secret: SecretCandidates): void {
  const authorization = headers.authorization;
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) {
    throw new RequestError(401, "缺少或无效的 Bearer Token");
  }
  const supplied = Buffer.from(authorization.slice("Bearer ".length), "utf8");
  let matched = false;
  for (const candidate of secrets(secret)) {
    const expected = Buffer.from(candidate, "utf8");
    if (supplied.length === expected.length) {
      matched = timingSafeEqual(supplied, expected) || matched;
    }
  }
  if (!matched) {
    throw new RequestError(401, "Bearer Token 无效");
  }
}
