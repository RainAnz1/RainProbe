import type { Target } from "@/lib/db";
import { httpCheck } from "./http";
import { icmpPing } from "./icmp";
import { tcpPing } from "./tcp";
import type { PingOutcome } from "./tcp";

export function httpSchemeForPort(port: number): "http" | "https" {
  return port === 443 || port === 8443 || port === 9443 ? "https" : "http";
}

/** 按目标配置的检测方式执行一次探测 */
export async function runProbeForTarget(target: Target): Promise<PingOutcome> {
  const { host, port, checkMethod } = target;
  if (checkMethod === "http") {
    // 常见 TLS 端口走 HTTPS；IPv6 主机需加方括号。
    const scheme = httpSchemeForPort(port);
    const hostPart = host.includes(":") ? `[${host}]` : host;
    const portPart = port === 80 || port === 443 ? "" : `:${port}`;
    return httpCheck(`${scheme}://${hostPart}${portPart}/`);
  }
  if (checkMethod === "icmp") {
    return icmpPing(host);
  }
  return tcpPing(host, port);
}
