import { and, desc, eq, exists, gte, isNull, lte, notExists, or } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { sendTargetAlert } from "@/lib/alerts";
import { mapWithConcurrency } from "@/lib/concurrency";
import { errorText } from "@/lib/errors";
import { currentCheckTarget, findOpenIncident, openIncident, resolveIncident } from "@/lib/jobs/incidents";
import { formatDateTime, formatDuration } from "@/lib/format";
import { hostnameFromHostHeader, SSL_STATUS_LABELS, sslCheck } from "@/lib/probes/ssl";
import type { SslOutcome, SslStatus } from "@/lib/probes/ssl";

/** 到期分级告警：daysLeft 落入区间即告警，同一事件同一档位 10 天内不重复 */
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

/** 升级前已投递或正在退避的同一事件沿用旧键，恢复后再发生的故障独立去重。 */
async function sslAlertKey(legacyKey: string, incidentId: number): Promise<string> {
  const outbox = schema.notificationOutbox;
  const [legacy] = await db.select({ id: outbox.id })
    .from(outbox)
    .where(and(eq(outbox.dedupKey, legacyKey), eq(outbox.incidentId, incidentId)))
    .limit(1);
  return legacy ? legacyKey : `${legacyKey}:incident:${incidentId}`;
}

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
          .where(and(
            eq(schema.sslChecks.targetId, schema.targets.id),
            eq(schema.sslChecks.revision, schema.targets.sslRevision),
            lte(schema.sslChecks.ts, Math.floor(Date.now() / 1000)),
          ))),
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

  await mapWithConcurrency(list, 4, async (checked) => {
    let result: SslOutcome;
    try {
      const certificateHost = hostnameFromHostHeader(checked.httpHostHeader, checked.host);
      result = await sslCheck(checked.host, checked.port, 8000, certificateHost);
    } catch (err) {
      result = failOutcome(errorText(err));
    }

    const target = await currentCheckTarget(checked, "ssl");
    if (!target) return;
    const now = Math.floor(Date.now() / 1000);
    await db.insert(schema.sslChecks)
      .values({
        targetId: target.id,
        revision: target.sslRevision,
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
    const currentIncident = await findOpenIncident(target, "ssl");
    let open: typeof currentIncident | undefined = currentIncident;
    const wasExpiring = open?.summary.startsWith("SSL 证书剩余 ") ?? false;
    // 未读到证书时不能判定临期状态发生了变化。保留原事件，连接错误仍单独提醒。
    const unreadableWhileExpiring = wasExpiring && !result.retrieved;
    if (open && result.status === "valid" && (!band || !wasExpiring)) {
      if (await resolveIncident(open.id, now)) {
        let startedAt = open.startedAt;
        if (open.summary === SSL_STATUS_LABELS.expired) {
          const [expired] = await db.select({ notAfter: schema.sslChecks.notAfter })
            .from(schema.sslChecks)
            .where(and(
              eq(schema.sslChecks.targetId, target.id),
              eq(schema.sslChecks.revision, target.sslRevision),
              eq(schema.sslChecks.status, "expired"),
              gte(schema.sslChecks.ts, open.startedAt),
              lte(schema.sslChecks.ts, now),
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
    if (!hasValidityIncident) return;
    let incidentId: number;
    if (!open) {
      const inserted = await openIncident(target, "ssl", incidentSummary, now);
      if (!inserted) return;
      incidentId = inserted.id;
    } else {
      incidentId = open.id;
      if (!unreadableWhileExpiring && open.summary !== incidentSummary) {
        await db.update(schema.incidents)
          .set({ summary: incidentSummary })
          .where(and(eq(schema.incidents.id, incidentId), isNull(schema.incidents.resolvedAt)));
      }
    }

    if (result.status !== "valid") {
      const eventName = SSL_STATUS_LABELS[result.status];
      const expires = result.status === "expired" && result.notAfter !== null
        ? `过期时间 ${formatDateTime(result.notAfter)}（北京时间）。`
        : "";
      const error = result.error && result.error !== eventName ? `探测结果：${result.error}。` : "";
      const startedAt = result.status === "expired" ? result.notAfter : open?.startedAt;
      const context = unreadableWhileExpiring ? "本轮未读取到证书，原临期告警仍在跟踪中。" : "";
      await sendTargetAlert(target, "ssl", {
        title: `⚠️ ${target.name} ${SSL_STATUS_LABELS[result.status]}`,
        body: `${target.host}:${target.port} ${result.error ?? SSL_STATUS_LABELS[result.status]}`,
        dedupKey: await sslAlertKey(`ssl:${target.id}:status:${result.status}`, incidentId),
        dedupWindowSec: 10 * 86_400,
        event: { kind: "ssl", action: "open", incidentId },
        feishu: {
          eventName,
          durationSec: unreadableWhileExpiring ? null : now - (startedAt ?? now),
          detail: `${eventName}。${expires}${error}${context}`,
          advice: SSL_GUIDANCE[result.status],
        },
      }, now);
      return;
    }
    if (!band) return;

    await sendTargetAlert(target, "ssl", {
      title: `⚠️ ${target.name} ${band.label}`,
      body: `${target.host} 证书剩余 ${daysLeft} 天（${result.issuer ?? "未知签发者"}，到期 ${formatDateTime(result.notAfter)}）`,
      dedupKey: await sslAlertKey(`ssl:${target.id}:${band.band}`, incidentId),
      dedupWindowSec: 10 * 86_400,
      event: { kind: "ssl", action: "open", incidentId, severity: "warning" },
      feishu: {
        eventName: band.label,
        durationSec: now - (open?.startedAt ?? now),
        detail: `证书剩余 ${daysLeft} 天，到期时间 ${formatDateTime(result.notAfter)}（北京时间）。`,
        advice: "在到期前续签并部署新证书，再确认对外端点已更新。",
      },
    }, now);
  });
}
