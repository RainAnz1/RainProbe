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

/** 尚无快照时两个值都为空。连接失败虽然没有剩余天数，仍需关注。 */
export function needsCertificateAttention(status: SslStatus | null, daysLeft: number | null): boolean {
  return (status !== null && status !== "valid") || (daysLeft !== null && daysLeft <= 30);
}

export function certificateAttentionLabel({ target, sslStatus, sslDaysLeft }: {
  target: { enabled: boolean; sslMonitor: boolean };
  sslStatus: SslStatus | null;
  sslDaysLeft: number | null;
}): string | null {
  if (!target.enabled || !target.sslMonitor || !needsCertificateAttention(sslStatus, sslDaysLeft)) return null;
  return sslStatus && sslStatus !== "valid"
    ? SSL_STATUS_LABELS[sslStatus] ?? sslStatus
    : `证书剩余 ${sslDaysLeft} 天`;
}
