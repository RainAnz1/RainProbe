import { createHmac, randomUUID } from "node:crypto";
import nodemailer from "nodemailer";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type SubscriberType = "email" | "webhook";

export interface Subscriber {
  id: number;
  type: SubscriberType;
  endpoint: string;
  /** 只暴露"是否配置了签名密钥"，密钥本身不出库外。 */
  hasWebhookSecret: boolean;
  confirmed: boolean;
  createdAt: number;
  confirmedAt: number | null;
}

export interface SubscribeResult {
  status: "created" | "exists_pending" | "exists_confirmed";
  id: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

function smtpReady(): boolean {
  return Boolean(process.env.ALERT_SMTP_HOST?.trim());
}

function getBaseUrl(): string {
  return (process.env.PUBLIC_URL ?? process.env.NEXTAUTH_URL ?? "http://localhost:3000").replace(/\/$/, "");
}

// ---------------------------------------------------------------------------
// Subscribe
// ---------------------------------------------------------------------------

export async function subscribe(type: SubscriberType, endpoint: string, webhookSecret?: string | null): Promise<SubscribeResult> {
  const [existing] = await db
    .select()
    .from(schema.statusSubscribers)
    .where(and(eq(schema.statusSubscribers.type, type), eq(schema.statusSubscribers.endpoint, endpoint)))
    .limit(1);

  if (existing) {
    return {
      status: existing.confirmed ? "exists_confirmed" : "exists_pending",
      id: existing.id,
    };
  }

  const now = nowSec();
  const verifyToken = randomUUID();
  const unsubscribeToken = randomUUID();
  const confirmed = type === "webhook";

  const [row] = await db
    .insert(schema.statusSubscribers)
    .values({
      type,
      endpoint,
      webhookSecret: webhookSecret ?? null,
      verifyToken,
      unsubscribeToken,
      confirmed,
      createdAt: now,
      confirmedAt: confirmed ? now : null,
    })
    .returning({ id: schema.statusSubscribers.id });

  return { status: "created", id: row.id };
}

// ---------------------------------------------------------------------------
// Confirm (email double opt-in)
// ---------------------------------------------------------------------------

export async function confirmSubscriber(token: string): Promise<boolean> {
  const [row] = await db
    .select()
    .from(schema.statusSubscribers)
    .where(eq(schema.statusSubscribers.verifyToken, token))
    .limit(1);
  if (!row || row.confirmed) return Boolean(row);

  await db.update(schema.statusSubscribers)
    .set({ confirmed: true, confirmedAt: nowSec() })
    .where(eq(schema.statusSubscribers.id, row.id));
  return true;
}

// ---------------------------------------------------------------------------
// Unsubscribe
// ---------------------------------------------------------------------------

export async function unsubscribeByToken(token: string): Promise<boolean> {
  const deleted = await db
    .delete(schema.statusSubscribers)
    .where(eq(schema.statusSubscribers.unsubscribeToken, token))
    .returning({ id: schema.statusSubscribers.id });
  return deleted.length > 0;
}

// ---------------------------------------------------------------------------
// Admin queries
// ---------------------------------------------------------------------------

export async function listSubscribers(): Promise<Subscriber[]> {
  const rows = await db
    .select({
      id: schema.statusSubscribers.id,
      type: schema.statusSubscribers.type,
      endpoint: schema.statusSubscribers.endpoint,
      webhookSecret: schema.statusSubscribers.webhookSecret,
      confirmed: schema.statusSubscribers.confirmed,
      createdAt: schema.statusSubscribers.createdAt,
      confirmedAt: schema.statusSubscribers.confirmedAt,
    })
    .from(schema.statusSubscribers);

  // Webhook 签名密钥不得离开服务端（管理接口在 AUTH_ENABLED=false 时对所有访问者开放），
  // 列表只回报"是否已配置"。发送侧 dispatchToSubscribers 自行查库取密钥。
  return rows.map(({ webhookSecret, ...rest }) => ({
    ...rest,
    hasWebhookSecret: Boolean(webhookSecret),
  })) as unknown as Subscriber[];
}

export async function deleteSubscriber(id: number): Promise<boolean> {
  const deleted = await db
    .delete(schema.statusSubscribers)
    .where(eq(schema.statusSubscribers.id, id))
    .returning({ id: schema.statusSubscribers.id });
  return deleted.length > 0;
}

// ---------------------------------------------------------------------------
// Send confirmation email
// ---------------------------------------------------------------------------

export async function sendConfirmationEmail(subscriberId: number): Promise<void> {
  const [row] = await db
    .select()
    .from(schema.statusSubscribers)
    .where(eq(schema.statusSubscribers.id, subscriberId))
    .limit(1);
  if (!row || row.type !== "email" || row.confirmed) return;
  if (!smtpReady()) throw new Error("SMTP 未配置，无法发送确认邮件");

  const base = getBaseUrl();
  const confirmUrl = `${base}/api/status/subscribe/confirm?token=${row.verifyToken}`;
  const title = process.env.STATUS_PAGE_TITLE ?? "Server SSL Monitor";

  const host = process.env.ALERT_SMTP_HOST!;
  const port = Number(process.env.ALERT_SMTP_PORT || 465);
  const user = process.env.ALERT_SMTP_USER;
  const transport = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: user ? { user, pass: process.env.ALERT_SMTP_PASS ?? "" } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });

  await transport.sendMail({
    from: process.env.ALERT_SMTP_FROM ?? user ?? "server-ssl",
    to: row.endpoint,
    subject: `[${title}] 确认订阅状态通知`,
    text: [
      `您正在订阅 ${title} 的状态变更通知。`,
      "",
      "请点击以下链接完成确认：",
      confirmUrl,
      "",
      "如果这不是您本人操作，请忽略此邮件。",
    ].join("\n"),
  });
}

// ---------------------------------------------------------------------------
// Dispatch notifications to confirmed subscribers
// ---------------------------------------------------------------------------

interface StatusEvent {
  title: string;
  body: string;
  kind: "incident" | "announcement";
  severity: string;
  ts: number;
}

export async function dispatchToSubscribers(event: StatusEvent): Promise<void> {
  const confirmed = await db
    .select()
    .from(schema.statusSubscribers)
    .where(eq(schema.statusSubscribers.confirmed, true));

  const emailSubs = confirmed.filter((s) => s.type === "email");
  const webhookSubs = confirmed.filter((s) => s.type === "webhook");

  await Promise.allSettled([
    ...emailSubs.map((s) => sendEventEmail(s, event)),
    ...webhookSubs.map((s) => sendEventWebhook(s, event)),
  ]);
}

async function sendEventEmail(
  subscriber: typeof schema.statusSubscribers.$inferSelect,
  event: StatusEvent,
): Promise<void> {
  if (!smtpReady()) return;

  const base = getBaseUrl();
  const unsubUrl = `${base}/api/status/subscribe/unsubscribe?token=${subscriber.unsubscribeToken}`;
  const title = process.env.STATUS_PAGE_TITLE ?? "Server SSL Monitor";

  const host = process.env.ALERT_SMTP_HOST!;
  const port = Number(process.env.ALERT_SMTP_PORT || 465);
  const user = process.env.ALERT_SMTP_USER;
  const transport = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: user ? { user, pass: process.env.ALERT_SMTP_PASS ?? "" } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });

  await transport.sendMail({
    from: process.env.ALERT_SMTP_FROM ?? user ?? "server-ssl",
    to: subscriber.endpoint,
    subject: `[${title}] ${event.title}`,
    text: [
      event.body,
      "",
      "---",
      `退订：${unsubUrl}`,
    ].join("\n"),
  });
}

async function sendEventWebhook(
  subscriber: typeof schema.statusSubscribers.$inferSelect,
  event: StatusEvent,
): Promise<void> {
  const timestamp = String(nowSec());
  const payload = JSON.stringify({
    title: event.title,
    body: event.body,
    kind: event.kind,
    severity: event.severity,
    ts: event.ts,
  });
  const headers: Record<string, string> = { "Content-Type": "application/json" };

  if (subscriber.webhookSecret) {
    headers["X-Server-SSL-Timestamp"] = timestamp;
    headers["X-Server-SSL-Signature"] = `sha256=${createHmac("sha256", subscriber.webhookSecret).update(`${timestamp}.${payload}`).digest("hex")}`;
  }

  await fetch(subscriber.endpoint, {
    method: "POST",
    headers,
    body: payload,
    signal: AbortSignal.timeout(10_000),
  });
}
