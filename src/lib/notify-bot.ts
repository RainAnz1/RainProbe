import { createHmac, timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq, gt } from "drizzle-orm";
import packageInfo from "../../package.json";
import { db, schema } from "@/lib/db";
import type { Target } from "@/lib/db";

/**
 * 对外通知机器人对接层。
 *
 * 平台内部的告警正文是给人看的中文文本，外部机器人需要的是可路由、可模板化的结构化字段，
 * 因此这里定义一份**版本化**的通知载荷契约，并提供两条投递路径：
 *
 * - 推送：`bot` 渠道 POST 到 `ALERT_BOT_URL`，复用告警模块的按渠道去重、失败退避与发送记录
 * - 拉取：`notification_outbox` 表按自增 id 作游标，`GET /api/integrations/notifications` 增量读取
 *
 * 两条路径的载荷由同一个 `buildNotificationPayload()` 产生，字段完全一致。
 * 契约只增字段、不改语义、不删字段；不兼容变更必须提升 `version`。
 */

export const NOTIFICATION_PAYLOAD_VERSION = 1;

/** 通知类型。与目标告警类型对齐，`test` 为管理员手动触发的测试通知。 */
export type NotificationKind = "down" | "ssl" | "gfw" | "test";
/** 通知动作。`escalate` 为持续故障分级升级。 */
export type NotificationAction = "open" | "resolved" | "escalate" | "test";
export type NotificationSeverity = "critical" | "warning" | "info" | "recovery";

/** 调用点在 `AlertMessage.event` 上附带的结构化元数据。 */
export interface NotificationEvent {
  kind: NotificationKind;
  action: NotificationAction;
  /** 升级等级，非升级通知留空。 */
  level?: number | null;
  /** 关联事件 id，测试通知留空。 */
  incidentId?: number | null;
  /** 不传则按 kind/action 推导。 */
  severity?: NotificationSeverity;
  /** 由 `sendTargetAlert()` 注入，调用点不需要自己填。 */
  target?: Target;
}

export interface NotificationTargetPayload {
  id: number;
  name: string;
  host: string;
  port: number;
  tag: string;
}

export interface NotificationPayload {
  version: number;
  /** 幂等键，等于告警去重键，例如 `down:open:12`。消费方应据此去重。 */
  id: string;
  ts: number;
  kind: NotificationKind;
  action: NotificationAction;
  level: number | null;
  severity: NotificationSeverity;
  title: string;
  body: string;
  target: NotificationTargetPayload | null;
  incidentId: number | null;
  source: { app: string; version: string };
}

/** `sendAlert()` 传进来的消息，避免与 `@/lib/alerts` 形成循环导入。 */
interface OutboxInput {
  title: string;
  body: string;
  dedupKey: string;
  dedupWindowSec: number;
  event?: NotificationEvent;
}

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

function hasValue(value: string | undefined): boolean {
  return Boolean(value?.trim());
}

export function botUrlConfigured(): boolean {
  return hasValue(process.env.ALERT_BOT_URL);
}

export function botUrlReady(): boolean {
  const value = process.env.ALERT_BOT_URL;
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function botSigned(): boolean {
  return botUrlReady() && hasValue(process.env.ALERT_BOT_SECRET);
}

/** 未显式指定严重程度时按类型推导；恢复通知一律是 `recovery`。 */
function deriveSeverity(event: NotificationEvent): NotificationSeverity {
  if (event.severity) return event.severity;
  if (event.action === "resolved") return "recovery";
  if (event.action === "test") return "info";
  if (event.kind === "down") return "critical";
  return "warning";
}

function tagName(tagId: number | null): string {
  if (tagId === null) return "";
  const row = db
    .select({ name: schema.tags.name })
    .from(schema.tags)
    .where(eq(schema.tags.id, tagId))
    .get();
  return row?.name ?? "";
}

function targetPayload(target: Target | undefined): NotificationTargetPayload | null {
  if (!target) return null;
  return {
    id: target.id,
    name: target.name,
    host: target.host,
    port: target.port,
    tag: tagName(target.tagId),
  };
}

/** 构造对外通知载荷。推送与拉取共用，保证两种投递方式字段一致。 */
export function buildNotificationPayload(
  msg: OutboxInput,
  event: NotificationEvent,
  ts = nowSec(),
): NotificationPayload {
  return {
    version: NOTIFICATION_PAYLOAD_VERSION,
    id: msg.dedupKey,
    ts,
    kind: event.kind,
    action: event.action,
    level: event.level ?? null,
    severity: deriveSeverity(event),
    title: msg.title,
    body: msg.body,
    target: targetPayload(event.target),
    incidentId: event.incidentId ?? null,
    source: {
      app: "server-ssl",
      version: process.env.APP_VERSION?.trim() || packageInfo.version,
    },
  };
}

/**
 * 把一条通知写入事件流。去重语义与告警渠道一致：`dedupWindowSec` 内已有同一 `dedup_key`
 * 的记录就跳过，避免每轮探测重复入库；窗口过期后同一事件可以再次入库（SSL 分级提醒依赖这一点）。
 *
 * 没有 `event` 元数据的告警不入库——只有带结构化类型的通知才对外部机器人有意义。
 */
export function writeOutbox(msg: OutboxInput, options: { bypassDedup?: boolean } = {}): NotificationPayload | null {
  const event = msg.event;
  if (!event) return null;

  const ts = nowSec();
  if (!options.bypassDedup && msg.dedupWindowSec > 0) {
    const existing = db
      .select({ id: schema.notificationOutbox.id })
      .from(schema.notificationOutbox)
      .where(
        and(
          eq(schema.notificationOutbox.dedupKey, msg.dedupKey),
          gt(schema.notificationOutbox.ts, ts - msg.dedupWindowSec),
        ),
      )
      .limit(1)
      .get();
    if (existing) return null;
  }

  const payload = buildNotificationPayload(msg, event, ts);
  db.insert(schema.notificationOutbox)
    .values({
      dedupKey: payload.id,
      ts: payload.ts,
      kind: payload.kind,
      action: payload.action,
      level: payload.level,
      severity: payload.severity,
      targetId: payload.target?.id ?? null,
      incidentId: payload.incidentId,
      title: payload.title,
      body: payload.body,
      payload: JSON.stringify(payload),
    })
    .run();
  return payload;
}

/**
 * `bot` 渠道发送器：POST 结构化载荷到 `ALERT_BOT_URL`。
 * 签名方案与通用 Webhook 渠道一致（基串 `${timestamp}.${rawBody}`），接收端必须用原始请求体验签。
 * 错误文本里不得出现地址或密钥。
 */
export async function sendBot(title: string, body: string, msg: OutboxInput): Promise<void> {
  const url = process.env.ALERT_BOT_URL;
  if (!url) throw new Error("通知机器人未配置");
  const event = msg.event ?? { kind: "test" as const, action: "test" as const };
  const timestamp = String(nowSec());
  const payload = JSON.stringify(
    buildNotificationPayload({ ...msg, title, body }, event, Number(timestamp)),
  );
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const secret = process.env.ALERT_BOT_SECRET;
  if (secret) {
    headers["X-Server-SSL-Timestamp"] = timestamp;
    headers["X-Server-SSL-Signature"] =
      `sha256=${createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex")}`;
  }
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers,
      body: payload,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("TimeoutError") || message.includes("abort")) {
      throw new Error("通知机器人请求超时");
    }
    throw new Error(`通知机器人网络错误: ${message.replace(/https?:\/\/\S+/g, "[REDACTED]")}`);
  }
  if (!res.ok) throw new Error(`通知机器人 HTTP ${res.status}`);
}

export interface NotificationListItem {
  id: number;
  payload: NotificationPayload;
}

/** 按自增 id 游标增量读取事件流；`sinceId` 为消费方上次处理到的 id（不含）。 */
export function listNotifications(
  sinceId = 0,
  limit = 50,
): { notifications: NotificationListItem[]; nextCursor: number } {
  const bounded = Math.min(Math.max(Math.trunc(limit) || 0, 1), 200);
  const rows = db
    .select({ id: schema.notificationOutbox.id, payload: schema.notificationOutbox.payload })
    .from(schema.notificationOutbox)
    .where(gt(schema.notificationOutbox.id, Math.max(Math.trunc(sinceId) || 0, 0)))
    .orderBy(asc(schema.notificationOutbox.id))
    .limit(bounded)
    .all();

  const notifications: NotificationListItem[] = [];
  for (const row of rows) {
    try {
      notifications.push({ id: row.id, payload: JSON.parse(row.payload) as NotificationPayload });
    } catch {
      // 载荷损坏时跳过该行，但游标必须继续前进，否则消费方会永远卡在这一条上。
      console.error(`[notify-bot] 事件 ${row.id} 载荷解析失败，已跳过`);
    }
  }
  const nextCursor = rows.at(-1)?.id ?? Math.max(Math.trunc(sinceId) || 0, 0);
  return { notifications, nextCursor };
}

/** 事件流当前最大 id，供消费方首次接入时跳过历史。 */
export function latestNotificationId(): number {
  const row = db
    .select({ id: schema.notificationOutbox.id })
    .from(schema.notificationOutbox)
    .orderBy(desc(schema.notificationOutbox.id))
    .limit(1)
    .get();
  return row?.id ?? 0;
}

export type IntegrationAuthResult = "disabled" | "unauthorized" | "ok";

/**
 * 拉取接口鉴权。
 *
 * **不得**改用 `isAuthorizedMutation()`：`AUTH_ENABLED=false` 时它对所有访问者放行，
 * 而本接口的载荷含 host、port 和探测错误原文。必须使用独立的 `ALERT_BOT_PULL_TOKEN`，
 * 未配置时接口整体返回 404（默认关闭）。
 */
export function authorizeIntegration(req: Request): IntegrationAuthResult {
  const expected = process.env.ALERT_BOT_PULL_TOKEN?.trim();
  if (!expected) return "disabled";

  const header = req.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const provided = match?.[1]?.trim() ?? "";
  if (!provided) return "unauthorized";

  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return "unauthorized";
  return timingSafeEqual(a, b) ? "ok" : "unauthorized";
}
