import { createHmac, timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq, gt } from "drizzle-orm";
import packageInfo from "../../package.json";
import { db, dbReady, schema } from "@/lib/db";
import type { Target } from "@/lib/db";

export const NOTIFICATION_PAYLOAD_VERSION = 1;

export type NotificationKind = "down" | "ssl" | "gfw" | "host" | "test";
export type NotificationAction = "open" | "resolved" | "escalate" | "test";
export type NotificationSeverity = "critical" | "warning" | "info" | "recovery";

export interface NotificationEvent {
  kind: NotificationKind;
  action: NotificationAction;
  level?: number | null;
  incidentId?: number | null;
  severity?: NotificationSeverity;
  target?: Target;
  node?: { id: string; name: string; region: string };
  hostAlertId?: number | null;
}

export interface NotificationTargetPayload {
  id: number;
  name: string;
  host: string;
  port: number;
  tag: string;
}

export interface NotificationNodePayload {
  id: string;
  name: string;
  region: string;
}

export interface NotificationPayload {
  version: number;
  id: string;
  ts: number;
  kind: NotificationKind;
  action: NotificationAction;
  level: number | null;
  severity: NotificationSeverity;
  title: string;
  body: string;
  target: NotificationTargetPayload | null;
  node: NotificationNodePayload | null;
  incidentId: number | null;
  /** 主机告警的关联 id。主机告警不挂在 incidents 表上，incidentId 恒为 null，
   *  接收端要合并 open/resolved 卡片只能靠这个字段。 */
  hostAlertId: number | null;
  source: { app: string; version: string };
}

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

function deriveSeverity(event: NotificationEvent): NotificationSeverity {
  if (event.severity) return event.severity;
  if (event.action === "resolved") return "recovery";
  if (event.action === "test") return "info";
  if (event.kind === "down") return "critical";
  return "warning";
}

async function tagNames(targetId: number): Promise<string> {
  const rows = await db
    .select({ name: schema.tags.name })
    .from(schema.targetTags)
    .innerJoin(schema.tags, eq(schema.tags.id, schema.targetTags.tagId))
    .where(eq(schema.targetTags.targetId, targetId));
  return rows.map((r) => r.name).join(", ");
}

async function targetPayload(target: Target | undefined): Promise<NotificationTargetPayload | null> {
  if (!target) return null;
  return {
    id: target.id,
    name: target.name,
    host: target.host,
    port: target.port,
    tag: await tagNames(target.id),
  };
}

export async function buildNotificationPayload(
  msg: OutboxInput,
  event: NotificationEvent,
  ts = nowSec(),
): Promise<NotificationPayload> {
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
    target: await targetPayload(event.target),
    node: event.node ? { id: event.node.id, name: event.node.name, region: event.node.region } : null,
    incidentId: event.incidentId ?? null,
    hostAlertId: event.hostAlertId ?? null,
    source: {
      app: "server-ssl",
      version: process.env.APP_VERSION?.trim() || packageInfo.version,
    },
  };
}

export async function writeOutbox(msg: OutboxInput, options: { bypassDedup?: boolean } = {}): Promise<NotificationPayload | null> {
  const event = msg.event;
  if (!event) return null;

  const ts = nowSec();
  if (!options.bypassDedup && msg.dedupWindowSec > 0) {
    const [existing] = await db
      .select({ id: schema.notificationOutbox.id })
      .from(schema.notificationOutbox)
      .where(
        and(
          eq(schema.notificationOutbox.dedupKey, msg.dedupKey),
          gt(schema.notificationOutbox.ts, ts - msg.dedupWindowSec),
        ),
      )
      .limit(1);
    if (existing) return null;
  }

  const payload = await buildNotificationPayload(msg, event, ts);
  await db.insert(schema.notificationOutbox)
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
    });
  return payload;
}

export async function sendBot(title: string, body: string, msg: OutboxInput): Promise<void> {
  const url = process.env.ALERT_BOT_URL;
  if (!url) throw new Error("通知机器人未配置");
  const event = msg.event ?? { kind: "test" as const, action: "test" as const };
  const timestamp = String(nowSec());
  const payload = JSON.stringify(
    await buildNotificationPayload({ ...msg, title, body }, event, Number(timestamp)),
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

export async function listNotifications(
  sinceId = 0,
  limit = 50,
): Promise<{ notifications: NotificationListItem[]; nextCursor: number }> {
  await dbReady;
  const bounded = Math.min(Math.max(Math.trunc(limit) || 0, 1), 200);
  const rows = await db
    .select({ id: schema.notificationOutbox.id, payload: schema.notificationOutbox.payload })
    .from(schema.notificationOutbox)
    .where(gt(schema.notificationOutbox.id, Math.max(Math.trunc(sinceId) || 0, 0)))
    .orderBy(asc(schema.notificationOutbox.id))
    .limit(bounded);

  const notifications: NotificationListItem[] = [];
  for (const row of rows) {
    try {
      notifications.push({ id: row.id, payload: JSON.parse(row.payload) as NotificationPayload });
    } catch {
      console.error(`[notify-bot] 事件 ${row.id} 载荷解析失败，已跳过`);
    }
  }
  const nextCursor = rows.at(-1)?.id ?? Math.max(Math.trunc(sinceId) || 0, 0);
  return { notifications, nextCursor };
}

export async function latestNotificationId(): Promise<number> {
  await dbReady;
  const [row] = await db
    .select({ id: schema.notificationOutbox.id })
    .from(schema.notificationOutbox)
    .orderBy(desc(schema.notificationOutbox.id))
    .limit(1);
  return row?.id ?? 0;
}

export type IntegrationAuthResult = "disabled" | "unauthorized" | "ok";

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
