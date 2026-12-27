import { createHmac, randomUUID } from "node:crypto";
import nodemailer from "nodemailer";
import { and, desc, eq, gt, isNotNull } from "drizzle-orm";
import { db, dbReady, schema } from "@/lib/db";
import type { Target } from "@/lib/db";
import { targetAlertDecision, type TargetAlertKind } from "@/lib/alert-rules";
import { botSigned, botUrlConfigured, botUrlReady, sendBot, writeOutbox, type NotificationEvent } from "@/lib/notify-bot";
import { feishuSettingsStatus, readFeishuConfiguration } from "@/lib/feishu-settings";
import { formatDateTime, formatDuration } from "@/lib/format";
import { currentCheckTarget } from "@/lib/jobs/incidents";
import { notificationIdForDelivery } from "@/lib/incident-trace";

export const ALERT_CHANNELS = ["telegram", "email", "webhook", "feishu", "bot"] as const;
export type AlertChannel = (typeof ALERT_CHANNELS)[number];

interface FeishuAlertDetails {
  eventName: string;
  durationSec: number | null;
  detail: string;
  advice?: string;
  observedAt?: number;
}

export interface AlertMessage {
  title: string;
  body: string;
  dedupKey: string;
  dedupWindowSec: number;
  event?: NotificationEvent;
  feishu?: FeishuAlertDetails;
}

export interface AlertChannelStatus {
  id: AlertChannel;
  label: string;
  configured: boolean;
  ready: boolean;
  detail: string;
  signed?: boolean;
}

export interface AlertDeliveryResult {
  channel: AlertChannel;
  status: "sent" | "failed" | "skipped_success" | "deferred";
  error: string | null;
  attempt: number | null;
  nextRetryAt: number | null;
}

const RETRY_DELAYS_SECONDS = [60, 300, 900, 3_600, 21_600];

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

function hasValue(value: string | undefined): boolean {
  return Boolean(value?.trim());
}

function validHttpUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function alertChannelStatuses(feishu = readFeishuConfiguration()): AlertChannelStatus[] {
  const telegramConfigured = hasValue(process.env.ALERT_TELEGRAM_BOT_TOKEN) || hasValue(process.env.ALERT_TELEGRAM_CHAT_ID);
  const telegramReady = hasValue(process.env.ALERT_TELEGRAM_BOT_TOKEN) && hasValue(process.env.ALERT_TELEGRAM_CHAT_ID);

  const emailConfigured = [
    process.env.ALERT_SMTP_HOST,
    process.env.ALERT_SMTP_USER,
    process.env.ALERT_SMTP_PASS,
    process.env.ALERT_SMTP_FROM,
    process.env.ALERT_SMTP_TO,
  ].some(hasValue);
  const smtpPort = Number(process.env.ALERT_SMTP_PORT || 465);
  const emailReady = hasValue(process.env.ALERT_SMTP_HOST)
    && (hasValue(process.env.ALERT_SMTP_TO) || hasValue(process.env.ALERT_SMTP_USER))
    && Number.isInteger(smtpPort)
    && smtpPort >= 1
    && smtpPort <= 65_535;

  const webhookConfigured = hasValue(process.env.ALERT_WEBHOOK_URL);
  const webhookReady = validHttpUrl(process.env.ALERT_WEBHOOK_URL);

  return [
    {
      id: "telegram",
      label: "Telegram",
      configured: telegramConfigured,
      ready: telegramReady,
      detail: telegramReady ? "Bot Token 与 Chat ID 已配置" : telegramConfigured ? "配置不完整" : "未配置",
    },
    {
      id: "email",
      label: "邮件",
      configured: emailConfigured,
      ready: emailReady,
      detail: emailReady ? `SMTP 已配置（端口 ${smtpPort}）` : emailConfigured ? "SMTP 配置不完整或端口无效" : "未配置",
    },
    {
      id: "webhook",
      label: "Webhook",
      configured: webhookConfigured,
      ready: webhookReady,
      detail: webhookReady ? "HTTP(S) 地址已配置" : webhookConfigured ? "地址格式无效" : "未配置",
      signed: webhookReady && hasValue(process.env.ALERT_WEBHOOK_SECRET),
    },
    {
      id: "feishu",
      label: "飞书",
      ...feishuSettingsStatus(feishu),
    },
    {
      id: "bot",
      label: "通知机器人",
      configured: botUrlConfigured(),
      ready: botUrlReady(),
      detail: botUrlReady()
        ? "结构化载荷推送地址已配置"
        : botUrlConfigured()
          ? "地址格式无效"
          : "未配置",
      signed: botSigned(),
    },
  ];
}

export function alertChannelsConfigured(feishu = readFeishuConfiguration()): AlertChannel[] {
  return alertChannelStatuses(feishu).filter((channel) => channel.ready).map((channel) => channel.id);
}

async function recentlySent(dedupKey: string, channel: AlertChannel, windowSec: number): Promise<boolean> {
  const [row] = await db
    .select({ id: schema.alertsLog.id })
    .from(schema.alertsLog)
    .where(
      and(
        eq(schema.alertsLog.dedupKey, dedupKey),
        eq(schema.alertsLog.channel, channel),
        eq(schema.alertsLog.ok, true),
        gt(schema.alertsLog.ts, nowSec() - windowSec),
      ),
    )
    .limit(1);
  return row !== undefined;
}

async function latestDelivery(dedupKey: string, channel: AlertChannel) {
  const [row] = await db
    .select()
    .from(schema.alertsLog)
    .where(and(eq(schema.alertsLog.dedupKey, dedupKey), eq(schema.alertsLog.channel, channel)))
    .orderBy(desc(schema.alertsLog.ts), desc(schema.alertsLog.id))
    .limit(1);
  return row;
}

function retryDelay(attempt: number): number {
  return RETRY_DELAYS_SECONDS[Math.min(Math.max(attempt - 1, 0), RETRY_DELAYS_SECONDS.length - 1)];
}

async function sendTelegram(title: string, body: string): Promise<void> {
  const token = process.env.ALERT_TELEGRAM_BOT_TOKEN;
  const chatId = process.env.ALERT_TELEGRAM_CHAT_ID;
  if (!token || !chatId) throw new Error("Telegram 配置不完整");
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: `${title}\n${body}` }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Telegram HTTP ${res.status}`);
}

async function sendEmail(title: string, body: string): Promise<void> {
  const host = process.env.ALERT_SMTP_HOST;
  const to = process.env.ALERT_SMTP_TO ?? process.env.ALERT_SMTP_USER;
  if (!host || !to) throw new Error("SMTP 配置不完整");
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
    from: process.env.ALERT_SMTP_FROM ?? user ?? "rainprobe",
    to,
    subject: title,
    text: body,
  });
}

async function sendWebhook(title: string, body: string): Promise<void> {
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) throw new Error("Webhook 未配置");
  const timestamp = String(nowSec());
  const payload = JSON.stringify({ title, body, ts: Number(timestamp) });
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const secret = process.env.ALERT_WEBHOOK_SECRET;
  if (secret) {
    headers["X-Server-SSL-Timestamp"] = timestamp;
    headers["X-Server-SSL-Signature"] = `sha256=${createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex")}`;
  }
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: payload,
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Webhook HTTP ${res.status}`);
}

async function sendFeishu(msg: AlertMessage, config: ReturnType<typeof readFeishuConfiguration>): Promise<void> {
  if (!config.credentials) throw new Error("飞书 Webhook 未配置");
  const { url, secret } = config.credentials;
  const now = nowSec();
  const timestamp = String(now);
  const target = msg.event?.target;
  const host = target?.host ?? "";
  const address = host.includes(":") ? `[${host}]` : host;
  const reachability = msg.event?.kind === "gfw";
  const test = msg.event?.action === "test";
  const recovered = msg.event?.action === "resolved";
  const subject = msg.feishu ? `${target?.name ?? "RainProbe"} ${msg.feishu.eventName}` : msg.title;
  const durationSec = msg.feishu?.durationSec;
  const phase = test ? "测试" : recovered ? "恢复" : msg.event?.action === "escalate" ? "升级" : "告警";
  const observedAt = msg.feishu?.observedAt ?? now;
  const snapshot = formatDateTime(observedAt, { seconds: true });
  const textBlock = (content: string) => ({ tag: "div", text: { tag: "plain_text", content } });
  const facts = [];
  if (target && reachability) {
    facts.push(`域名 / IP：${host}`, "辅助检查：TCP 80/443、HTTP 80、HTTPS 443 和 ICMP");
  } else if (target?.checkMethod === "icmp" && msg.event?.kind === "down") {
    facts.push(`域名 / IP：${host}`, "检查方式：ICMP Ping");
  } else if (target) {
    facts.push(`域名 / IP：${address}:${target.port}`);
  }
  if (durationSec != null) {
    facts.push(`持续时间：${formatDuration(Math.max(0, durationSec))}`);
    facts.push(`起始时间：${formatDateTime(observedAt - durationSec, { seconds: true })}（北京时间）`);
  }
  facts.push(`快照时间：${snapshot}（北京时间）`);
  const elements = [textBlock(msg.feishu?.detail ?? msg.body)];
  if (msg.feishu?.advice) elements.push(textBlock(`处理建议：${msg.feishu.advice}`));
  const template = test ? "blue"
    : recovered ? "green"
      : msg.event?.severity === "warning" ? "orange" : "red";

  const panelUrl = process.env.ALERT_PANEL_URL?.trim();
  const panel = panelUrl && URL.canParse(panelUrl) ? new URL(panelUrl) : null;
  const canLink = panel && ["https:", "http:"].includes(panel.protocol) && !panel.username && !panel.password && !panel.search && !panel.hash;
  const detailAction = target && canLink ? [{
    tag: "action", actions: [{ tag: "button", text: { tag: "plain_text", content: reachability ? "查看辅助检查" : "查看目标诊断" },
      url: `${panel.href.replace(/\/$/, "")}/targets/${target.id}${reachability ? "#reachability" : ""}`, type: "default" }],
  }] : [];

  const payload: Record<string, unknown> = {
    msg_type: "interactive",
    card: {
      header: {
        title: { tag: "plain_text", content: `【${phase}】 · ${subject}` },
        template,
      },
      elements: [
        ...elements,
        { tag: "hr" },
        textBlock(facts.join("\n")),
        ...detailAction,
        // 同时携带 RainProbe 与旧版 Server SSL 字样，兼容自定义关键词校验的存量飞书机器人。
        { tag: "note", elements: [{ tag: "plain_text", content: msg.event?.incidentId ? `RainProbe · Server SSL · 事件 #${msg.event.incidentId}` : "RainProbe · Server SSL" }] },
      ],
    },
  };
  if (secret) {
    const stringToSign = `${timestamp}\n${secret}`;
    const sign = createHmac("sha256", stringToSign).update("").digest("base64");
    payload.timestamp = timestamp;
    payload.sign = sign;
  }
  const jsonBody = JSON.stringify(payload);
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: jsonBody,
      signal: AbortSignal.timeout(10_000),
      redirect: config.source === "panel" ? "error" : "follow",
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("TimeoutError") || msg.includes("abort")) throw new Error("飞书请求超时");
    throw new Error("飞书网络错误");
  }
  if (!res.ok) throw new Error(`飞书 HTTP ${res.status}`);
  let json: Record<string, unknown>;
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    throw new Error("飞书响应不是合法 JSON");
  }
  if (typeof json.code !== "number" || json.code !== 0) {
    const statusCode = json.code ?? json.StatusCode;
    if (statusCode === 0) return;
    const code = typeof statusCode === "number" && Number.isFinite(statusCode) ? statusCode : "unknown";
    if (config.source === "panel") throw new Error(`飞书业务错误 ${code}`);
    const bizMsg = typeof json.msg === "string"
      ? json.msg.replace(/https?:\/\/\S+/g, "[REDACTED]")
      : typeof json.StatusMessage === "string"
        ? json.StatusMessage.replace(/https?:\/\/\S+/g, "[REDACTED]")
        : "未知业务错误";
    throw new Error(`飞书业务错误 ${code}: ${bizMsg}`);
  }
}

const SENDERS: Record<AlertChannel, (
  title: string,
  body: string,
  msg: AlertMessage,
  feishu: ReturnType<typeof readFeishuConfiguration>,
) => Promise<void>> = {
  telegram: sendTelegram,
  email: sendEmail,
  webhook: sendWebhook,
  feishu: (_title, _body, msg, config) => sendFeishu(msg, config),
  bot: sendBot,
};

export async function sendAlert(
  msg: AlertMessage,
  options: { channels?: AlertChannel[]; bypassDedup?: boolean; canContinue?: () => Promise<boolean> } = {},
): Promise<AlertDeliveryResult[]> {
  await dbReady;
  const feishu = readFeishuConfiguration();
  await writeOutbox(msg, { bypassDedup: options.bypassDedup });

  const configured = alertChannelsConfigured(feishu);
  const channels = options.channels?.filter((channel) => configured.includes(channel)) ?? configured;
  const results: AlertDeliveryResult[] = [];

  for (const channel of channels) {
    const previous = await latestDelivery(msg.dedupKey, channel);
    if (!options.bypassDedup && await recentlySent(msg.dedupKey, channel, msg.dedupWindowSec)) {
      results.push({ channel, status: "skipped_success", error: null, attempt: null, nextRetryAt: null });
      continue;
    }
    if (!options.bypassDedup && previous && !previous.ok && previous.nextRetryAt && previous.nextRetryAt > nowSec()) {
      results.push({ channel, status: "deferred", error: previous.error, attempt: previous.attempt, nextRetryAt: previous.nextRetryAt });
      continue;
    }

    // 入队、去重和前一渠道的网络等待期间均可能发生恢复、复发或停用。
    if (options.canContinue && !(await options.canContinue())) break;
    if (channel === "feishu") {
      // 本次消息只发给原定机器人。配置变更时既不沿用旧凭据，也不转发到新群。
      const current = readFeishuConfiguration();
      if (current.source !== feishu.source || current.credentials?.url !== feishu.credentials?.url ||
          current.credentials?.secret !== feishu.credentials?.secret) continue;
    }
    const ts = nowSec();
    const attempt = previous && !previous.ok ? previous.attempt + 1 : 1;
    let error: string | null = null;
    try {
      await SENDERS[channel](msg.title, msg.body, msg, feishu);
    } catch (reason) {
      error = (reason instanceof Error ? reason.message : String(reason)).slice(0, 1_000);
      console.error(`[alert] ${channel} 发送失败:`, error);
    }
    // 恢复只在事件关闭时触发，测试只由管理员手动触发，均不会进入下一轮调度。
    const oneShot = msg.event?.action === "resolved" || msg.event?.action === "test";
    const nextRetryAt = error && !oneShot ? ts + retryDelay(attempt) : null;
    await db.insert(schema.alertsLog)
      .values({ dedupKey: msg.dedupKey, title: msg.title, channel, ok: error === null, error, attempt, nextRetryAt, ts });
    results.push({
      channel,
      status: error === null ? "sent" : "failed",
      error,
      attempt,
      nextRetryAt,
    });
  }
  return results;
}

export async function sendTargetAlert(
  checked: Target,
  kind: TargetAlertKind,
  msg: AlertMessage & { feishu: FeishuAlertDetails },
  now = Math.floor(Date.now() / 1000),
): Promise<{ decision: ReturnType<typeof targetAlertDecision>; deliveries: AlertDeliveryResult[] }> {
  const escalation = msg.event?.action === "escalate";
  const resolved = msg.event?.action === "resolved";
  async function currentRecipient() {
    const target = await currentCheckTarget(checked, kind, msg.event?.incidentId, resolved ? "resolved" : "open");
    // 升级文案和去重键依赖生成时的阶梯。若已变更，不能用旧等级投递。
    if (escalation && (!target?.alertEscalationEnabled || target.alertEscalationSteps !== checked.alertEscalationSteps)) {
      return undefined;
    }
    return target;
  }
  const target = await currentRecipient();
  if (!target) return { decision: { allowed: false, reason: "target_changed" }, deliveries: [] };
  const decision = targetAlertDecision(target, kind, now);
  const enriched: AlertMessage = msg.event ? { ...msg, feishu: { ...msg.feishu, observedAt: now }, event: { ...msg.event, target } } : msg;
  if (!decision.allowed) return { decision, deliveries: [] };
  const deliveries = await sendAlert(enriched, {
    async canContinue() {
      const current = await currentRecipient();
      return current !== undefined && targetAlertDecision(current, kind, nowSec()).allowed;
    },
  });
  return { decision, deliveries };
}

export async function sendTestAlert(channel: AlertChannel): Promise<AlertDeliveryResult> {
  const result = await sendAlert(
    {
      title: "RainProbe 测试通知",
      body: "告警渠道测试成功。此消息由管理员手动触发。",
      dedupKey: `test:${channel}:${randomUUID()}`,
      dedupWindowSec: 0,
      event: { kind: "test", action: "test" },
      feishu: {
        eventName: "飞书测试通知",
        durationSec: null,
        detail: "收到此卡片表示面板可以向当前飞书群发送告警。",
      },
    },
    { channels: [channel], bypassDedup: true },
  );
  return result[0] ?? {
    channel,
    status: "failed",
    error: "渠道未正确配置",
    attempt: null,
    nextRetryAt: null,
  };
}

export async function listAlertDeliveries(limit = 100, channel?: AlertChannel) {
  await dbReady;
  const { alertsLog, notificationOutbox: outbox, targets, incidents } = schema;
  const recent = db.select().from(alertsLog)
    .where(channel ? eq(alertsLog.channel, channel) : undefined)
    .orderBy(desc(alertsLog.ts), desc(alertsLog.id))
    .limit(Math.min(Math.max(limit, 1), 500))
    .as("recent");
  return db.select({
    id: recent.id,
    ts: recent.ts,
    channel: recent.channel,
    title: recent.title,
    dedupKey: recent.dedupKey,
    ok: recent.ok,
    error: recent.error,
    attempt: recent.attempt,
    nextRetryAt: recent.nextRetryAt,
    incidentId: outbox.incidentId,
    // 事件按开始时间清理，投递按发送时间清理。保留历史编号，单独标明链接是否可用。
    incidentAvailable: isNotNull(incidents.id).mapWith(Boolean),
    action: outbox.action,
    targetId: targets.id,
  }).from(recent)
    .leftJoin(outbox, eq(outbox.id, notificationIdForDelivery(recent)))
    .leftJoin(targets, eq(targets.id, outbox.targetId))
    .leftJoin(incidents, and(
      eq(incidents.id, outbox.incidentId),
      eq(incidents.targetId, targets.id),
      eq(incidents.kind, outbox.kind),
    ))
    .orderBy(desc(recent.ts), desc(recent.id));
}
