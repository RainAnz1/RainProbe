import { isIP } from "node:net";

export interface TargetInput {
  name: string;
  host: string;
  port: number;
  kind: "domain" | "ip";
  groupName: string;
  checkMethod: "tcp" | "icmp" | "http";
  enabled: boolean;
  sslMonitor: boolean;
}

const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*\.?$/i;

export function isValidHost(host: string): boolean {
  if (isIP(host) !== 0) return true;
  return host.length <= 253 && DOMAIN_RE.test(host);
}

export function validateTargetInput(
  body: unknown,
): { ok: true; value: TargetInput } | { ok: false; error: string } {
  if (body === null || typeof body !== "object") {
    return { ok: false, error: "请求体必须是 JSON 对象" };
  }
  const b = body as Record<string, unknown>;

  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (name.length < 1 || name.length > 64) {
    return { ok: false, error: "名称必填，且不超过 64 个字符" };
  }

  const host = typeof b.host === "string" ? b.host.trim().toLowerCase() : "";
  if (!isValidHost(host)) {
    return { ok: false, error: "host 必须是合法的域名或 IP" };
  }

  const port = Number(b.port ?? 443);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: "端口必须是 1-65535 的整数" };
  }

  const kind: "domain" | "ip" = isIP(host) !== 0 ? "ip" : "domain";

  const checkMethodRaw = typeof b.checkMethod === "string" ? b.checkMethod : "tcp";
  if (checkMethodRaw !== "tcp" && checkMethodRaw !== "icmp" && checkMethodRaw !== "http") {
    return { ok: false, error: "检测方式只能是 tcp / icmp / http" };
  }

  const groupName = typeof b.groupName === "string" ? b.groupName.trim() : "";
  if (groupName.length > 32) {
    return { ok: false, error: "分组名不超过 32 个字符" };
  }

  return {
    ok: true,
    value: {
      name,
      host,
      port,
      kind,
      groupName,
      checkMethod: checkMethodRaw,
      enabled: b.enabled === undefined ? true : b.enabled === true || b.enabled === "true",
      // 未显式指定时，仅对常见 TLS 端口默认开启证书监控，避免对 SSH/数据库等端口产生无效检查
      sslMonitor:
        b.sslMonitor === undefined ? port === 443 || port === 8443 : b.sslMonitor === true || b.sslMonitor === "true",
    },
  };
}
