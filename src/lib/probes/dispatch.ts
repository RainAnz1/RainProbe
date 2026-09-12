import type { Target } from "@/lib/db";
import { httpCheck } from "./http";
import { icmpPing } from "./icmp";
import { tcpPing } from "./tcp";
import type { PingOutcome } from "./tcp";

/** 按目标配置的检测方式执行一次探测 */
export async function runProbeForTarget(target: Target): Promise<PingOutcome> {
  const { host, port, checkMethod } = target;
  if (checkMethod === "http") {
    // 约定：443 走 HTTPS，其余端口走 HTTP；IPv6 主机需加方括号
    const scheme = port === 443 ? "https" : "http";
    const hostPart = host.includes(":") ? `[${host}]` : host;
    const portPart = port === 80 || port === 443 ? "" : `:${port}`;
    return httpCheck(`${scheme}://${hostPart}${portPart}/`);
  }
  if (checkMethod === "icmp") {
    return icmpPing(host);
  }
  return tcpPing(host, port);
}
