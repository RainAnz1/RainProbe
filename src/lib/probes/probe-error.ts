export const PROBE_ERROR_KINDS = [
  "dns",
  "timeout",
  "connection_refused",
  "tls",
  "http_status",
  "network",
  "unknown",
] as const;

export type ProbeErrorKind = (typeof PROBE_ERROR_KINDS)[number];

export const PROBE_ERROR_LABELS: Record<ProbeErrorKind, string> = {
  dns: "DNS 解析失败",
  timeout: "连接超时",
  connection_refused: "连接被拒绝",
  tls: "TLS/证书异常",
  http_status: "HTTP 状态异常",
  network: "网络不可达",
  unknown: "未知错误",
};

/** 只取 HTTP 探测器写在开头的实际响应码，忽略期望范围、重试次数和重定向错误。 */
export function httpStatusFromError(error: string | null | undefined): number | null {
  const match = /^HTTP ([1-5]\d{2})(?=$|[（(\s])/i.exec(error ?? "");
  return match ? Number(match[1]) : null;
}

export function httpStatusFamily(status: number): string {
  return `${Math.floor(status / 100)}xx`;
}

export function httpStatusLabel(status: number): string {
  return `HTTP ${status} · ${httpStatusFamily(status)}`;
}

/** 总览和事件页都只解释最近一轮失败，重试后成功的轮次没有失败码。 */
export function probeFailure(sample: {
  ok: boolean;
  errorKind: ProbeErrorKind | null;
  error: string | null;
} | null | undefined) {
  if (!sample || sample.ok) return { errorKind: null, httpStatus: null };
  const errorKind = sample.errorKind ?? classifyProbeError(sample.error);
  const httpStatus = errorKind === "http_status" ? httpStatusFromError(sample.error) : null;
  return { errorKind, httpStatus };
}

export function probeFailureLabel(kind: ProbeErrorKind, status: number | null): string {
  return kind === "http_status" && status !== null ? httpStatusLabel(status) : PROBE_ERROR_LABELS[kind];
}

/** 将不同探测器和 Node.js 返回的错误文本归一为稳定分类。 */
export function classifyProbeError(error: string | null | undefined): ProbeErrorKind {
  const value = (error ?? "").toLowerCase();
  if (/^http \d{3}|重定向/.test(value)) return "http_status";
  if (/enotfound|eai_again|getaddrinfo|name or service not known|dns/.test(value)) return "dns";
  if (/timeout|etimedout|timed out/.test(value)) return "timeout";
  if (/econnrefused|connection refused/.test(value)) return "connection_refused";
  if (
    /tls|ssl|certificate|cert_|self[- ]signed|unable to verify|hostname.*match|wrong version number|handshake/.test(
      value,
    )
  ) {
    return "tls";
  }
  if (/econnreset|enetunreach|ehostunreach|network|socket hang up|unreachable/.test(value)) {
    return "network";
  }
  return "unknown";
}
