import nodemailer from "nodemailer";
import { and, eq, gt } from "drizzle-orm";
import { db, schema } from "@/lib/db";

export interface AlertMessage {
  title: string;
  body: string;
  /** 去重键：同键在窗口期内发送成功过一次后不再重复发送 */
  dedupKey: string;
  dedupWindowSec: number;
}

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

/** 告警环境变量是否已配置某个渠道（供 UI 提示用） */
export function alertChannelsConfigured(): string[] {
  const configured: string[] = [];
  if (process.env.ALERT_TELEGRAM_BOT_TOKEN && process.env.ALERT_TELEGRAM_CHAT_ID) {
    configured.push("telegram");
  }
  if (process.env.ALERT_SMTP_HOST && (process.env.ALERT_SMTP_TO || process.env.ALERT_SMTP_USER)) {
    configured.push("email");
  }
  if (process.env.ALERT_WEBHOOK_URL) {
    configured.push("webhook");
  }
  return configured;
}

/** 同一去重键在窗口期内成功发送过则跳过（发送失败的会重试） */
function recentlySent(dedupKey: string, windowSec: number): boolean {
  const row = db
    .select()
    .from(schema.alertsLog)
    .where(
      and(
        eq(schema.alertsLog.dedupKey, dedupKey),
        eq(schema.alertsLog.ok, true),
        gt(schema.alertsLog.ts, nowSec() - windowSec),
      ),
    )
    .limit(1)
    .get();
  return row !== undefined;
}

async function sendTelegram(title: string, body: string): Promise<void> {
  const token = process.env.ALERT_TELEGRAM_BOT_TOKEN;
  const chatId = process.env.ALERT_TELEGRAM_CHAT_ID;
  if (!token || !chatId) return;
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: `${title}\n${body}` }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`telegram HTTP ${res.status}`);
  }
}

async function sendEmail(title: string, body: string): Promise<void> {
  const host = process.env.ALERT_SMTP_HOST;
  const to = process.env.ALERT_SMTP_TO ?? process.env.ALERT_SMTP_USER;
  if (!host || !to) return;
  const port = Number(process.env.ALERT_SMTP_PORT ?? 465);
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
    to,
    subject: title,
    text: body,
  });
}

async function sendWebhook(title: string, body: string): Promise<void> {
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title, body, ts: nowSec() }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`webhook HTTP ${res.status}`);
  }
}

/** 向所有已配置的渠道发送告警，逐渠道记录发送日志 */
export async function sendAlert(msg: AlertMessage): Promise<void> {
  const channels = alertChannelsConfigured();
  if (channels.length === 0) return;
  if (recentlySent(msg.dedupKey, msg.dedupWindowSec)) return;

  const ts = nowSec();
  const senders: Array<[string, () => Promise<void>]> = [
    ["telegram", () => sendTelegram(msg.title, msg.body)],
    ["email", () => sendEmail(msg.title, msg.body)],
    ["webhook", () => sendWebhook(msg.title, msg.body)],
  ];

  for (const [channel, send] of senders) {
    if (!channels.includes(channel)) continue;
    let ok = true;
    let error: string | null = null;
    try {
      await send();
    } catch (err) {
      ok = false;
      error = err instanceof Error ? err.message : String(err);
      console.error(`[alert] ${channel} 发送失败:`, error);
    }
    db.insert(schema.alertsLog)
      .values({ dedupKey: msg.dedupKey, channel, ok, error, ts })
      .run();
  }
}
