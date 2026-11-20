import { and, eq, isNull, notExists } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { sendTargetAlert } from "@/lib/alerts";
import { errorText } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { hostnameFromHostHeader, SSL_STATUS_LABELS, sslCheck } from "@/lib/probes/ssl";
import type { SslOutcome, SslStatus } from "@/lib/probes/ssl";

/** 到期分级告警：daysLeft 落入区间即告警，同一桶 10 天内不重复 */
const THRESHOLD_BANDS: Array<{ max: number; band: string; label: string }> = [
  { max: 1, band: "d1", label: "证书 1 天内到期" },
  { max: 3, band: "d3", label: "证书 3 天内到期" },
  { max: 7, band: "d7", label: "证书 7 天内到期" },
  { max: 14, band: "d14", label: "证书 14 天内到期" },
  { max: 30, band: "d30", label: "证书 30 天内到期" },
];

const SSL_INCIDENT_DAYS = 7;

const SSL_GUIDANCE: Record<Exclude<SslStatus, "valid">, string> = {
  expired: "立即续签并部署新证书，再检查对外端点是否已加载新证书。",
  not_yet_valid: "核对服务器和监控主机 的时间，并换用当前已生效的证书。",
  hostname_mismatch: "确认探测域名和 HTTPS 配置，并部署覆盖该域名的证书。",
  self_signed: "公网服务请换用受信任的证书。内网服务请核对客户端信任配置。",
  untrusted_chain: "检查签发机构与中间证书，在 HTTPS 服务上部署完整证书链。",
  connection_error: "检查 HTTPS 服务、TLS 端口监听和防火墙配置。",
  unknown: "核对目标端口实际返回的证书、有效期和证书链。",
};

function failOutcome(error: string): SslOutcome {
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

/** 拉取证书、落库、分级告警、维护证书事件。首检任务仅选择没有证书快照的目标。 */
export async function runSslCycle(onlyUnchecked = false): Promise<void> {
  const list = await db
    .select()
    .from(schema.targets)
    .where(and(
      eq(schema.targets.enabled, true),
      eq(schema.targets.sslMonitor, true),
      onlyUnchecked ? notExists(
        db.select({ id: schema.sslChecks.id })
          .from(schema.sslChecks)
          .where(eq(schema.sslChecks.targetId, schema.targets.id)),
      ) : undefined,
    ));
  if (list.length === 0) return;

  const now = Math.floor(Date.now() / 1000);

  for (const target of list) {
    let result: SslOutcome;
    try {
      const certificateHost = hostnameFromHostHeader(target.httpHostHeader, target.host);
      result = await sslCheck(target.host, target.port, 8000, certificateHost);
    } catch (err) {
      result = failOutcome(errorText(err));
    }

    await db.insert(schema.sslChecks)
      .values({
        targetId: target.id,
        ts: now,
        issuer: result.issuer,
        subject: result.subject,
        notBefore: result.notBefore,
        notAfter: result.notAfter,
        daysLeft: result.daysLeft,
        retrieved: result.retrieved,
        status: result.status,
        hostnameValid: result.hostnameValid,
        chainTrusted: result.chainTrusted,
        selfSigned: result.selfSigned,
        sanJson: JSON.stringify(result.sans),
        fingerprint256: result.fingerprint256,
        chainJson: JSON.stringify(result.chain),
        authorizationError: result.authorizationError,
        valid: result.ok,
        error: result.error ?? null,
      });

    const daysLeft = result.daysLeft;
    const hasValidityIncident = result.status !== "valid" || (daysLeft ?? Infinity) <= SSL_INCIDENT_DAYS;
    const incidentSummary =
      result.status === "valid"
        ? `SSL 证书剩余 ${daysLeft} 天`
        : SSL_STATUS_LABELS[result.status];
    const [open] = await db
      .select()
      .from(schema.incidents)
      .where(
        and(
          eq(schema.incidents.targetId, target.id),
          eq(schema.incidents.kind, "ssl"),
          isNull(schema.incidents.resolvedAt),
        ),
      )
      .limit(1);
    // 通知载荷要带事件 id，新建分支必须回填，否则外部机器人拿不到关联事件。
    let incidentId: number | null = open?.id ?? null;
    if (hasValidityIncident && !open) {
      const [inserted] = await db.insert(schema.incidents)
        .values({
          targetId: target.id,
          kind: "ssl",
          summary: incidentSummary,
          startedAt: now,
        })
        .returning({ id: schema.incidents.id });
      incidentId = inserted.id;
    } else if (hasValidityIncident && open && open.summary !== incidentSummary) {
      await db.update(schema.incidents)
        .set({ summary: incidentSummary })
        .where(eq(schema.incidents.id, open.id));
    } else if (!hasValidityIncident && open) {
      await db.update(schema.incidents)
        .set({ resolvedAt: now })
        .where(eq(schema.incidents.id, open.id));
    }

    if (result.status !== "valid") {
      const eventName = SSL_STATUS_LABELS[result.status];
      const expires = result.status === "expired" && result.notAfter !== null
        ? `过期时间 ${formatDateTime(result.notAfter)}（北京时间）。`
        : "";
      const error = result.error && result.error !== eventName ? `探测结果：${result.error}。` : "";
      const startedAt = result.status === "expired" ? result.notAfter : open?.startedAt;
      await sendTargetAlert(target, "ssl", {
        title: `⚠️ ${target.name} ${SSL_STATUS_LABELS[result.status]}`,
        body: `${target.host}:${target.port} ${result.error ?? SSL_STATUS_LABELS[result.status]}`,
        dedupKey: `ssl:${target.id}:status:${result.status}`,
        dedupWindowSec: 10 * 86_400,
        event: { kind: "ssl", action: "open", incidentId },
        feishu: {
          eventName,
          durationSec: now - (startedAt ?? now),
          detail: `${eventName}。${expires}${error}请${SSL_GUIDANCE[result.status]}`,
        },
      }, now);
      continue;
    }
    if (daysLeft === null) continue;

    const band = THRESHOLD_BANDS.find((b) => daysLeft <= b.max);
    if (!band) continue;

    await sendTargetAlert(target, "ssl", {
      title: `⚠️ ${target.name} ${band.label}`,
      body: `${target.host} 证书剩余 ${daysLeft} 天（${result.issuer ?? "未知签发者"}，到期 ${formatDateTime(result.notAfter)}）`,
      dedupKey: `ssl:${target.id}:${band.band}`,
      dedupWindowSec: 10 * 86_400,
      event: { kind: "ssl", action: "open", incidentId, severity: "warning" },
      feishu: {
        eventName: band.label,
        durationSec: hasValidityIncident ? now - (open?.startedAt ?? now) : null,
        detail: `证书剩余 ${daysLeft} 天，到期时间 ${formatDateTime(result.notAfter)}（北京时间）。请在到期前续签并部署新证书，再确认对外端点已更新。`,
      },
    }, now);
  }
}
