import { and, desc, eq, exists, gte, isNull, notExists, or } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { sendTargetAlert } from "@/lib/alerts";
import { errorText } from "@/lib/errors";
import { resolveIncident } from "@/lib/jobs/incidents";
import { formatDateTime, formatDuration } from "@/lib/format";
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

const SSL_GUIDANCE: Record<Exclude<SslStatus, "valid">, string> = {
  expired: "立即续签并部署新证书，再检查对外端点是否已加载新证书。",
  not_yet_valid: "核对服务器和监控主机的时间，并换用当前已生效的证书。",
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

/** 快速轮询新目标和有未恢复证书事件的目标。 */
export async function runSslCycle(onlyNewOrOpen = false): Promise<void> {
  const list = await db
    .select()
    .from(schema.targets)
    .where(and(
      eq(schema.targets.enabled, true),
      eq(schema.targets.sslMonitor, true),
      onlyNewOrOpen ? or(
        notExists(db.select({ id: schema.sslChecks.id })
          .from(schema.sslChecks)
          .where(eq(schema.sslChecks.targetId, schema.targets.id))),
        exists(db.select({ id: schema.incidents.id })
          .from(schema.incidents)
          .where(and(
            eq(schema.incidents.targetId, schema.targets.id),
            eq(schema.incidents.kind, "ssl"),
            isNull(schema.incidents.resolvedAt),
          ))),
      ) : undefined,
    ));
  if (list.length === 0) return;

  for (const target of list) {
    let result: SslOutcome;
    try {
      const certificateHost = hostnameFromHostHeader(target.httpHostHeader, target.host);
      result = await sslCheck(target.host, target.port, 8000, certificateHost);
    } catch (err) {
      result = failOutcome(errorText(err));
    }

    const now = Math.floor(Date.now() / 1000);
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
    const band = daysLeft === null ? undefined : THRESHOLD_BANDS.find((b) => daysLeft <= b.max);
    const hasValidityIncident = result.status !== "valid" || band !== undefined;
    const incidentSummary =
      result.status === "valid"
        ? `SSL 证书剩余 ${daysLeft} 天`
        : SSL_STATUS_LABELS[result.status];
    const [currentIncident] = await db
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
    let open: typeof currentIncident | undefined = currentIncident;
    const wasExpiring = open?.summary.startsWith("SSL 证书剩余 ") ?? false;
    if (open && result.status === "valid" && (!band || !wasExpiring)) {
      if (await resolveIncident(open.id, now)) {
        let startedAt = open.startedAt;
        if (open.summary === SSL_STATUS_LABELS.expired) {
          const [expired] = await db.select({ notAfter: schema.sslChecks.notAfter })
            .from(schema.sslChecks)
            .where(and(
              eq(schema.sslChecks.targetId, target.id),
              eq(schema.sslChecks.status, "expired"),
              gte(schema.sslChecks.ts, open.startedAt),
            ))
            .orderBy(desc(schema.sslChecks.ts), desc(schema.sslChecks.id))
            .limit(1);
          startedAt = expired?.notAfter ?? startedAt;
        }
        const eventName = `${wasExpiring ? "证书临期" : open.summary}告警已恢复`;
        const durationSec = Math.max(0, now - startedAt);
        const detail = `证书检查通过，当前证书到期时间为 ${formatDateTime(result.notAfter)}（北京时间）。`;
        await sendTargetAlert(target, "ssl", {
          title: `✅ ${target.name} ${eventName}`,
          body: `${target.host}:${target.port} ${detail}本次异常持续 ${formatDuration(durationSec)}。`,
          dedupKey: `ssl:resolved:${open.id}`,
          dedupWindowSec: 3600,
          event: { kind: "ssl", action: "resolved", incidentId: open.id },
          feishu: { eventName, durationSec, detail },
        }, now);
      }
      open = undefined;
    }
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
        .onConflictDoNothing()
        .returning({ id: schema.incidents.id });
      if (!inserted) continue;
      incidentId = inserted.id;
    } else if (hasValidityIncident && open && open.summary !== incidentSummary) {
      await db.update(schema.incidents)
        .set({ summary: incidentSummary })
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
          detail: `${eventName}。${expires}${error}`,
          advice: SSL_GUIDANCE[result.status],
        },
      }, now);
      continue;
    }
    if (!band) continue;

    await sendTargetAlert(target, "ssl", {
      title: `⚠️ ${target.name} ${band.label}`,
      body: `${target.host} 证书剩余 ${daysLeft} 天（${result.issuer ?? "未知签发者"}，到期 ${formatDateTime(result.notAfter)}）`,
      dedupKey: `ssl:${target.id}:${band.band}`,
      dedupWindowSec: 10 * 86_400,
      event: { kind: "ssl", action: "open", incidentId, severity: "warning" },
      feishu: {
        eventName: band.label,
        durationSec: now - (open?.startedAt ?? now),
        detail: `证书剩余 ${daysLeft} 天，到期时间 ${formatDateTime(result.notAfter)}（北京时间）。`,
        advice: "在到期前续签并部署新证书，再确认对外端点已更新。",
      },
    }, now);
  }
}
