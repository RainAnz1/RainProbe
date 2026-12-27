import { and, desc, eq, gte, inArray, lte, type SQLWrapper } from "drizzle-orm";
import { db, dbReady, dbType, schema } from "@/lib/db";
import { httpStatusFromError } from "@/lib/probes/probe-error";
import { parsePositiveId } from "@/lib/validate";

export const TRACE_NOTICE_LIMIT = 20;
export const TRACE_DELIVERY_LIMIT = 100;

/** 旧去重键可跨事件复用。始终在全部通知中取发送时最近的一条，外层列可来自原表或其别名。 */
export function notificationIdForDelivery(delivery: { dedupKey: SQLWrapper; ts: SQLWrapper }) {
  const notices = schema.notificationOutbox;
  return db.select({ id: notices.id }).from(notices)
    .where(and(eq(notices.dedupKey, delivery.dedupKey), lte(notices.ts, delivery.ts)))
    .orderBy(desc(notices.ts), desc(notices.id)).limit(1);
}

export function parseIncidentId(raw: string | string[] | undefined) {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") return null;
  const id = parsePositiveId(raw.trim().replace(/^#/, ""));
  return id !== null && dbType === "postgres" && id > 2_147_483_647 ? null : id;
}

// 第三方错误可能携带 URL、密码、收件人等信息，只返回固定类别和已知格式的错误码。
function deliveryError(error: string | null): string {
  const text = error ?? "";
  const http = /^(?:飞书|Telegram|Webhook|通知机器人) HTTP ([1-5]\d{2})\b/.exec(text);
  if (http) return `HTTP ${http[1]}`;
  const feishu = /^飞书业务错误 (-?\d{1,9})(?:[：:]|$)/.exec(text);
  if (feishu) return `飞书业务错误 ${feishu[1]}`;
  if (/超时|timeout|timed out|ETIMEDOUT/i.test(text)) return "请求超时";
  if (/EAUTH|Invalid login|authentication failed/i.test(text)) return "认证失败";
  if (/证书|ECERT|certificate/i.test(text)) return "证书校验失败";
  if (/网络错误|ENOTFOUND|EAI_AGAIN|ECONN|fetch failed/i.test(text)) return "网络连接失败";
  return "请检查渠道配置和服务状态";
}

const channelNames = new Map([
  ["feishu", "飞书"], ["webhook", "Webhook"], ["telegram", "Telegram"], ["email", "邮件"], ["bot", "通知机器人"],
]);

/** 仅供后台按单个事件查阅。未投递的通知也要保留，不能从缺失的记录推断静默原因。 */
export async function getIncidentTrace(id: number) {
  await dbReady;
  const { incidents, targets, notificationOutbox: notices, alertsLog: logs } = schema;
  const [row] = await db.select({
    id: incidents.id, kind: incidents.kind, start: incidents.startedAt, end: incidents.resolvedAt,
    targetId: targets.id, name: targets.name, summary: incidents.summary,
  }).from(incidents).innerJoin(targets, eq(targets.id, incidents.targetId))
    .where(eq(incidents.id, id)).limit(1);
  if (!row) return null;
  // 首次探测的响应与渠道投递的响应彼此独立，不把故障原文传给追踪页。
  const { summary, ...incident } = row;
  const firstHttpStatus = incident.kind === "down" ? httpStatusFromError(summary) : null;

  const rows = await db.select({
    id: notices.id, ts: notices.ts, action: notices.action, level: notices.level,
  }).from(notices).where(and(
    eq(notices.incidentId, id), eq(notices.targetId, incident.targetId), eq(notices.kind, incident.kind),
  )).orderBy(desc(notices.ts), desc(notices.id)).limit(TRACE_NOTICE_LIMIT + 1);
  const visible = rows.slice(0, TRACE_NOTICE_LIMIT);

  const attempts = visible.length ? await db.select({
    noticeId: notices.id, id: logs.id, channel: logs.channel, ts: logs.ts,
    attempt: logs.attempt, ok: logs.ok, error: logs.error,
  }).from(notices).innerJoin(logs, and(
    eq(logs.dedupKey, notices.dedupKey), gte(logs.ts, notices.ts), eq(notices.id, notificationIdForDelivery(logs)),
  )).where(inArray(notices.id, visible.map((row) => row.id)))
    .orderBy(desc(logs.ts), desc(logs.id)).limit(TRACE_DELIVERY_LIMIT + 1) : [];

  const deliveries = attempts.slice(0, TRACE_DELIVERY_LIMIT).map((row) => ({
    id: row.id, noticeId: row.noticeId, ts: row.ts, channel: channelNames.get(row.channel) ?? "其他渠道",
    attempt: row.attempt, ok: row.ok, error: row.ok ? null : deliveryError(row.error),
  }));
  return {
    incident: { ...incident, firstHttpStatus },
    notifications: visible.map((row) => ({
      ...row, deliveries: deliveries.filter((delivery) => delivery.noticeId === row.id),
    })),
    moreNotifications: rows.length > TRACE_NOTICE_LIMIT,
    moreDeliveries: attempts.length > TRACE_DELIVERY_LIMIT,
  };
}
