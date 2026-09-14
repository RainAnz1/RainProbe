import tls from "node:tls";
import { isIP } from "node:net";
import type { PingOutcome } from "./tcp";

export const SSL_STATUSES = [
  "valid",
  "expired",
  "not_yet_valid",
  "hostname_mismatch",
  "self_signed",
  "untrusted_chain",
  "connection_error",
  "unknown",
] as const;

export type SslStatus = (typeof SSL_STATUSES)[number];

export const SSL_STATUS_LABELS: Record<SslStatus, string> = {
  valid: "证书有效",
  expired: "证书已过期",
  not_yet_valid: "证书尚未生效",
  hostname_mismatch: "域名不匹配",
  self_signed: "自签名证书",
  untrusted_chain: "证书链不可信",
  connection_error: "TLS 连接失败",
  unknown: "证书状态未知",
};

export interface SslChainItem {
  subject: string | null;
  issuer: string | null;
  notBefore: number | null;
  notAfter: number | null;
  fingerprint256: string | null;
}

export interface SslAssessmentInput {
  retrieved: boolean;
  notBefore: number | null;
  notAfter: number | null;
  hostnameValid: boolean | null;
  chainTrusted: boolean | null;
  selfSigned: boolean | null;
  now?: number;
}

export interface SslOutcome extends PingOutcome {
  retrieved: boolean;
  status: SslStatus;
  issuer: string | null;
  subject: string | null;
  notBefore: number | null;
  notAfter: number | null;
  daysLeft: number | null;
  hostnameValid: boolean | null;
  chainTrusted: boolean | null;
  selfSigned: boolean | null;
  sans: string[];
  fingerprint256: string | null;
  chain: SslChainItem[];
  authorizationError: string | null;
}

export function assessSslStatus(input: SslAssessmentInput): SslStatus {
  if (!input.retrieved) return "connection_error";
  const now = input.now ?? Math.floor(Date.now() / 1000);
  if (input.notAfter !== null && input.notAfter < now) return "expired";
  if (input.notBefore !== null && input.notBefore > now) return "not_yet_valid";
  if (input.hostnameValid === false) return "hostname_mismatch";
  if (input.selfSigned) return "self_signed";
  if (input.chainTrusted === false) return "untrusted_chain";
  if (
    input.notBefore !== null &&
    input.notAfter !== null &&
    input.hostnameValid === true &&
    input.chainTrusted === true
  ) {
    return "valid";
  }
  return "unknown";
}

export function parseSubjectAltNames(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(/,\s*/)
    .map((item) => item.replace(/^(DNS:|IP Address:)/i, ""))
    .filter(Boolean);
}

export function hostnameFromHostHeader(value: string, fallback: string): string {
  if (!value) return fallback;
  try {
    return new URL(`https://${value}`).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return fallback;
  }
}

function unixTime(value: string | undefined): number | null {
  if (!value) return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? Math.floor(time / 1000) : null;
}

function dnField(dn: unknown, key: string): string | null {
  if (!dn || typeof dn !== "object") return null;
  const value = (dn as Record<string, unknown>)[key];
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return null;
}

function certificateName(dn: unknown): string | null {
  return dnField(dn, "CN") ?? dnField(dn, "O");
}

function buildChain(certificate: tls.DetailedPeerCertificate): SslChainItem[] {
  const chain: SslChainItem[] = [];
  const seen = new Set<string>();
  let current: tls.DetailedPeerCertificate | undefined = certificate;
  while (current && chain.length < 10) {
    const identity = current.fingerprint256 || current.fingerprint || current.serialNumber;
    if (identity && seen.has(identity)) break;
    if (identity) seen.add(identity);
    chain.push({
      subject: certificateName(current.subject),
      issuer: certificateName(current.issuer),
      notBefore: unixTime(current.valid_from),
      notAfter: unixTime(current.valid_to),
      fingerprint256: current.fingerprint256 || null,
    });
    const next: tls.DetailedPeerCertificate | undefined = current.issuerCertificate;
    if (!next || next === current) break;
    current = next;
  }
  return chain;
}

function authorizationErrorText(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === "string") return value;
  if (value instanceof Error) {
    const code = (value as Error & { code?: string }).code;
    return code ? `${code}: ${value.message}` : value.message;
  }
  return String(value);
}

function chainTrustFromAuthorization(
  authorized: boolean,
  authorizationError: string | null,
): boolean | null {
  if (authorized) return true;
  if (!authorizationError) return null;
  // 这些错误发生在链已成功建立后的日期/主机名校验阶段，不代表信任锚失败。
  if (/ERR_TLS_CERT_ALTNAME_INVALID|CERT_HAS_EXPIRED|CERT_NOT_YET_VALID/i.test(authorizationError)) {
    return true;
  }
  return false;
}

function fail(error: string): SslOutcome {
  return {
    ok: false,
    retrieved: false,
    status: "connection_error",
    latencyMs: null,
    issuer: null,
    subject: null,
    notBefore: null,
    notAfter: null,
    daysLeft: null,
    hostnameValid: null,
    chainTrusted: null,
    selfSigned: null,
    sans: [],
    fingerprint256: null,
    chain: [],
    authorizationError: null,
    error,
  };
}

/** 拉取证书并分别评估日期、主机名、签发链与自签名状态。 */
export function sslCheck(
  host: string,
  port = 443,
  timeoutMs = 8000,
  certificateHost = host,
): Promise<SslOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    let socket: tls.TLSSocket | null = null;
    const finish = (result: SslOutcome) => {
      if (settled) return;
      settled = true;
      socket?.destroy();
      resolve(result);
    };

    const start = Date.now();
    try {
      socket = tls.connect({
        host,
        port,
        servername: isIP(certificateHost) === 0 ? certificateHost : undefined,
        // 即使验证失败也要获取证书，再把具体失败维度分别展示和告警。
        rejectUnauthorized: false,
      });
    } catch (error) {
      finish(fail(error instanceof Error ? error.message : String(error)));
      return;
    }

    socket.setTimeout(timeoutMs);
    socket.on("secureConnect", () => {
      const certificate = socket?.getPeerCertificate(true);
      if (!certificate || !certificate.raw || !socket) {
        finish(fail("未获取到证书"));
        return;
      }

      const notBefore = unixTime(certificate.valid_from);
      const notAfter = unixTime(certificate.valid_to);
      const hostnameError = tls.checkServerIdentity(certificateHost, certificate);
      const hostnameValid = !hostnameError;
      const authorizationError = authorizationErrorText(socket.authorizationError);
      const chainTrusted = chainTrustFromAuthorization(socket.authorized, authorizationError);
      const chain = buildChain(certificate);
      const selfSigned =
        Boolean(authorizationError && /SELF_SIGNED/i.test(authorizationError)) ||
        (chain.length === 1 && chain[0].subject !== null && chain[0].subject === chain[0].issuer);
      const status = assessSslStatus({
        retrieved: true,
        notBefore,
        notAfter,
        hostnameValid,
        chainTrusted,
        selfSigned,
      });
      const daysLeft =
        notAfter === null ? null : Math.ceil((notAfter - Date.now() / 1000) / 86_400);
      const detailError =
        status === "valid"
          ? undefined
          : hostnameError?.message ?? authorizationError ?? SSL_STATUS_LABELS[status];

      finish({
        ok: status === "valid",
        retrieved: true,
        status,
        latencyMs: Date.now() - start,
        issuer: certificateName(certificate.issuer),
        subject: certificateName(certificate.subject),
        notBefore,
        notAfter,
        daysLeft,
        hostnameValid,
        chainTrusted,
        selfSigned,
        sans: parseSubjectAltNames(certificate.subjectaltname),
        fingerprint256: certificate.fingerprint256 || null,
        chain,
        authorizationError,
        error: detailError,
      });
    });
    socket.on("timeout", () => finish(fail("timeout")));
    socket.on("error", (error) => finish(fail(error.message)));
  });
}
