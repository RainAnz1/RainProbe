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
