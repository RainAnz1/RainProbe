import type { Target } from "@/lib/db";
import { httpCheck } from "./http";
import { icmpPing } from "./icmp";
import { tcpPing } from "./tcp";
import type { PingOutcome } from "./tcp";

export function httpSchemeForPort(port: number): "http" | "https" {
  return port === 443 || port === 8443 || port === 9443 ? "https" : "http";
}

export function buildHttpProbeUrl(
  host: string,
  port: number,
  configuredScheme: "auto" | "http" | "https",
  path: string,
): string {
  const scheme = configuredScheme === "auto" ? httpSchemeForPort(port) : configuredScheme;
  const hostPart = host.includes(":") ? `[${host}]` : host;
  const isDefaultPort = (scheme === "http" && port === 80) || (scheme === "https" && port === 443);
  return `${scheme}://${hostPart}${isDefaultPort ? "" : `:${port}`}${path}`;
}

export async function retryProbe(
  probe: () => Promise<PingOutcome>,
  retries: number,
): Promise<PingOutcome> {
  let outcome: PingOutcome = { ok: false, latencyMs: null, error: "探测未执行" };
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    outcome = await probe();
    if (outcome.ok) return { ...outcome, retryCount: attempt };
    if (attempt < retries) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  return retries > 0
    ? { ...outcome, retryCount: retries, error: `${outcome.error ?? "探测失败"}（已重试 ${retries} 次）` }
    : outcome;
}

/** 按目标配置的检测方式执行探测，并应用每目标超时与重试策略。 */
export async function runProbeForTarget(target: Target): Promise<PingOutcome> {
  const { host, port, checkMethod } = target;
  return retryProbe(() => {
    if (checkMethod === "http") {
      return httpCheck(
        buildHttpProbeUrl(host, port, target.httpScheme, target.httpPath),
        target.timeoutMs,
        {
          method: target.httpMethod,
          expectedStatusMin: target.expectedStatusMin,
          expectedStatusMax: target.expectedStatusMax,
          hostHeader: target.httpHostHeader || undefined,
        },
      );
    }
    if (checkMethod === "icmp") {
      return icmpPing(host, Math.max(1, Math.ceil(target.timeoutMs / 1000)));
    }
    return tcpPing(host, port, target.timeoutMs);
  }, target.retries);
}
