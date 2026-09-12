import tls from "node:tls";
import { isIP } from "node:net";
import type { PingOutcome } from "./tcp";

export interface SslOutcome extends PingOutcome {
  issuer: string | null;
  subject: string | null;
  notBefore: number | null;
  notAfter: number | null;
  daysLeft: number | null;
}

const fail = (error: string): SslOutcome => ({
  ok: false,
  latencyMs: null,
  issuer: null,
  subject: null,
  notBefore: null,
  notAfter: null,
  daysLeft: null,
  error,
});

function dnField(dn: unknown, key: string): string | null {
  if (!dn || typeof dn !== "object") return null;
  const v = (dn as Record<string, unknown>)[key];
  if (typeof v === "string") return v;
  if (Array.isArray(v) && typeof v[0] === "string") return v[0];
  return null;
}

/** 拉取 TLS 证书信息（rejectUnauthorized=false，无效证书也要拿到到期时间） */
export function sslCheck(host: string, port = 443, timeoutMs = 8000): Promise<SslOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    let socket: tls.TLSSocket | null = null;
    const finish = (r: SslOutcome) => {
      if (settled) return;
      settled = true;
      socket?.destroy();
      resolve(r);
    };

    try {
      socket = tls.connect({
        host,
        port,
        // IP 目标无法携带 SNI
        servername: isIP(host) !== 0 ? undefined : host,
        rejectUnauthorized: false,
      });
    } catch (err) {
      finish(fail(err instanceof Error ? err.message : String(err)));
      return;
    }

    const start = Date.now();
    socket.setTimeout(timeoutMs);
    socket.on("secureConnect", () => {
      const cert = socket?.getPeerCertificate();
      if (!cert || !cert.valid_to) {
        finish(fail("未获取到证书"));
        return;
      }
      const notAfterMs = new Date(cert.valid_to).getTime();
      if (!Number.isFinite(notAfterMs)) {
        finish(fail("证书到期时间解析失败"));
        return;
      }
      const notBeforeMs = cert.valid_from ? new Date(cert.valid_from).getTime() : NaN;
      finish({
        ok: true,
        latencyMs: Date.now() - start,
        issuer: dnField(cert.issuer, "O") ?? dnField(cert.issuer, "CN"),
        subject: dnField(cert.subject, "CN"),
        notBefore: Number.isFinite(notBeforeMs) ? Math.floor(notBeforeMs / 1000) : null,
        notAfter: Math.floor(notAfterMs / 1000),
        daysLeft: Math.ceil((notAfterMs - Date.now()) / 86_400_000),
      });
    });
    socket.on("timeout", () => finish(fail("timeout")));
    socket.on("error", (err) => finish(fail(err.message)));
  });
}
