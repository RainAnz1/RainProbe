import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { eq } from "drizzle-orm";

process.env.DATABASE_TYPE = "sqlite";
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "server-ssl-alerts-"));
for (const key of Object.keys(process.env)) if (key.startsWith("ALERT_")) delete process.env[key];

test("告警渠道独立去重、失败退避且 Webhook 可签名", async () => {
  const originalFetch = globalThis.fetch;
  const original = {
    token: process.env.ALERT_TELEGRAM_BOT_TOKEN,
    chat: process.env.ALERT_TELEGRAM_CHAT_ID,
    webhook: process.env.ALERT_WEBHOOK_URL,
    secret: process.env.ALERT_WEBHOOK_SECRET,
  };
  process.env.ALERT_TELEGRAM_BOT_TOKEN = "test-token";
  process.env.ALERT_TELEGRAM_CHAT_ID = "test-chat";
  process.env.ALERT_WEBHOOK_URL = "https://hooks.example.test/alert";
  process.env.ALERT_WEBHOOK_SECRET = "signing-secret";

  let webhookRequest: { body: string; timestamp: string; signature: string } | null = null;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith("https://api.telegram.org/")) return new Response("no", { status: 500 });
    if (url === process.env.ALERT_WEBHOOK_URL) {
      const headers = new Headers(init?.headers);
      webhookRequest = {
        body: String(init?.body ?? ""),
        timestamp: headers.get("X-Server-SSL-Timestamp") ?? "",
        signature: headers.get("X-Server-SSL-Signature") ?? "",
      };
      return new Response("ok", { status: 200 });
    }
    throw new Error(`unexpected URL ${url}`);
  };

  try {
    const { db, schema } = await import("@/lib/db");
    const { alertChannelStatuses, sendAlert, sendTestAlert } = await import("@/lib/alerts");
    const statuses = alertChannelStatuses();
    assert.equal(statuses.find((item) => item.id === "telegram")?.ready, true);
    assert.equal(statuses.find((item) => item.id === "email")?.ready, false);
    assert.equal(statuses.find((item) => item.id === "webhook")?.signed, true);

    const message = { title: "test", body: "body", dedupKey: "incident:1", dedupWindowSec: 3600 };
    const first = await sendAlert(message);
    assert.deepEqual(first.map((item) => item.status), ["failed", "sent"]);
    let logs = db.select().from(schema.alertsLog).all();
    assert.equal(logs.length, 2);
    const failed = logs.find((item) => item.channel === "telegram");
    assert.equal(failed?.attempt, 1);
    assert.ok((failed?.nextRetryAt ?? 0) > (failed?.ts ?? 0));

    assert.ok(webhookRequest);
    const request = webhookRequest as { body: string; timestamp: string; signature: string };
    const expected = createHmac("sha256", "signing-secret")
      .update(`${request.timestamp}.${request.body}`)
      .digest("hex");
    assert.equal(request.signature, `sha256=${expected}`);

    const immediate = await sendAlert(message);
    assert.deepEqual(immediate.map((item) => item.status), ["deferred", "skipped_success"]);
    assert.equal(db.select().from(schema.alertsLog).all().length, 2);

    db.update(schema.alertsLog)
      .set({ nextRetryAt: Math.floor(Date.now() / 1000) - 1 })
      .where(eq(schema.alertsLog.channel, "telegram"))
      .run();
    const retry = await sendAlert(message);
    assert.deepEqual(retry.map((item) => item.status), ["failed", "skipped_success"]);
    logs = db.select().from(schema.alertsLog).all();
    assert.equal(logs.length, 3);
    assert.equal(logs.find((item) => item.id === 3)?.attempt, 2);

    const testResult = await sendTestAlert("webhook");
    assert.equal(testResult.status, "sent");
  } finally {
    globalThis.fetch = originalFetch;
    if (original.token === undefined) delete process.env.ALERT_TELEGRAM_BOT_TOKEN;
    else process.env.ALERT_TELEGRAM_BOT_TOKEN = original.token;
    if (original.chat === undefined) delete process.env.ALERT_TELEGRAM_CHAT_ID;
    else process.env.ALERT_TELEGRAM_CHAT_ID = original.chat;
    if (original.webhook === undefined) delete process.env.ALERT_WEBHOOK_URL;
    else process.env.ALERT_WEBHOOK_URL = original.webhook;
    if (original.secret === undefined) delete process.env.ALERT_WEBHOOK_SECRET;
    else process.env.ALERT_WEBHOOK_SECRET = original.secret;
  }
});

test("飞书测试与恢复失败没有重试时间，告警重试仍可关联到原目标和事件", async (t) => {
  const originalUrl = process.env.ALERT_FEISHU_WEBHOOK_URL;
  process.env.ALERT_FEISHU_WEBHOOK_URL = "https://feishu.example.invalid/hook";
  t.after(() => {
    if (originalUrl === undefined) delete process.env.ALERT_FEISHU_WEBHOOK_URL;
    else process.env.ALERT_FEISHU_WEBHOOK_URL = originalUrl;
  });
  let now = 1_800_000_000;
  let code = 19001;
  t.mock.method(Date, "now", () => now * 1000);
  t.mock.method(globalThis, "fetch", async () => Response.json({ code }));
  const { db, schema } = await import("@/lib/db");
  const { listAlertDeliveries, sendAlert, sendTestAlert } = await import("@/lib/alerts");
  const [target] = await db.insert(schema.targets)
    .values({ name: "测试服务", host: "internal.example.invalid", createdAt: now }).returning();
  const message = {
    title: "连接异常", body: "内部探测详情", dedupKey: "down:open:42", dedupWindowSec: 3600,
    event: { kind: "down", action: "open", incidentId: 42, target },
  } as const;
  const [failed] = await sendAlert(message, { channels: ["feishu"] });
  assert.equal(failed.nextRetryAt, now + 60);
  now += 60;
  code = 0;
  const [retry] = await sendAlert(message, { channels: ["feishu"] });
  assert.equal(retry.status, "sent");
  assert.equal(retry.attempt, 2);

  code = 19001;
  const [resolved] = await sendAlert({
    ...message, title: "已恢复", dedupKey: "down:resolved:42",
    event: { ...message.event, action: "resolved" },
  }, { channels: ["feishu"] });
  const manual = await sendTestAlert("feishu");
  for (const result of [resolved, manual]) {
    assert.equal(result.status, "failed");
    assert.equal(result.nextRetryAt, null);
  }

  const rows = await listAlertDeliveries(4, "feishu");
  assert.deepEqual(rows.map((r) => [r.action, r.targetId, r.incidentId, r.nextRetryAt]), [
    ["test", null, null, null],
    ["resolved", target.id, 42, null],
    ["open", target.id, 42, null],
    ["open", target.id, 42, now],
  ]);
  assert.doesNotMatch(JSON.stringify(rows), /内部探测详情|internal\.example\.invalid|hook/);
  await db.delete(schema.targets).where(eq(schema.targets.id, target.id));
  const [, deleted] = await listAlertDeliveries(2, "feishu");
  assert.equal(deleted.targetId, null);
  assert.equal(deleted.incidentId, 42);
});

test("投递记录只关联发送当时最近的同键通知，保留无匹配的历史记录", async () => {
  const { db, schema } = await import("@/lib/db");
  const { listAlertDeliveries } = await import("@/lib/alerts");
  const dedupKey = "ssl:6:d7";
  const notification = {
    dedupKey, kind: "ssl", action: "open", title: "证书临期", body: "", payload: "{}", severity: "warning",
  };
  await db.insert(schema.notificationOutbox).values([
    { ...notification, ts: 100, incidentId: 1 },
    { ...notification, ts: 200, incidentId: 2 },
    { ...notification, ts: 200, incidentId: 3 },
    { ...notification, ts: 201, incidentId: 4, dedupKey: "ssl:7:d7" },
  ]);
  const log = { dedupKey, channel: "bot", ok: true };
  await db.insert(schema.alertsLog).values([
    { ...log, ts: 99 }, { ...log, ts: 100 }, { ...log, ts: 150 }, { ...log, ts: 201 },
    { ...log, ts: 202, channel: "email" },
  ]);
  const rows = await listAlertDeliveries(4, "bot");
  assert.deepEqual(rows.map((row) => [row.ts, row.incidentId, row.action]), [
    [201, 3, "open"], [150, 1, "open"], [100, 1, "open"], [99, null, null],
  ]);
});

test("入队后、首个渠道发出前事件状态已变化，保留入队历史但停止发送", async (t) => {
  const { db, schema } = await import("@/lib/db");
  const { sendAlert } = await import("@/lib/alerts");
  process.env.ALERT_WEBHOOK_URL = "https://webhook.example.invalid/notify";
  t.after(() => { delete process.env.ALERT_WEBHOOK_URL; });
  const sends = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  const key = "down:resolved:prior";
  const result = await sendAlert({
    title: "恢复", body: "已连通", dedupKey: key, dedupWindowSec: 0,
    event: { kind: "down", action: "resolved", incidentId: 12 },
  }, { canContinue: async () => false });
  assert.deepEqual(result, []);
  assert.equal(sends.mock.callCount(), 0);
  const outbox = schema.notificationOutbox;
  assert.equal((await db.select().from(outbox).where(eq(outbox.dedupKey, key))).length, 1);
});

test("等待 Webhook 期间清除或切换飞书配置，不向原群、环境变量群或新群转发本次通知", async (t) => {
  const { sendAlert } = await import("@/lib/alerts");
  const { saveFeishuSettings, clearFeishuSettings } = await import("@/lib/feishu-settings");
  const webhook = "https://webhook.example.invalid/notify";
  const url = "https://open.feishu.cn/open-apis/bot/v2/hook/";
  process.env.ALERT_WEBHOOK_URL = webhook;
  process.env.ALERT_FEISHU_WEBHOOK_URL = url + "fallback";
  process.env.ALERT_BOT_URL = "https://bot.example.invalid/notify";
  t.after(async () => {
    delete process.env.ALERT_WEBHOOK_URL;
    delete process.env.ALERT_FEISHU_WEBHOOK_URL;
    delete process.env.ALERT_BOT_URL;
    await clearFeishuSettings();
  });
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    urls.push(String(input));
    if (input === webhook) {
      if (urls.length === 1) await clearFeishuSettings();
      else await saveFeishuSettings({ url: url + "new", secret: "" });
    }
    return Response.json({ code: 0 });
  });
  for (const action of ["clear", "replace"]) {
    await saveFeishuSettings({ url: url + "original", secret: "" });
    const deliveries = await sendAlert({
      title: "连接异常", body: "timeout", dedupKey: `changed-feishu:${action}`, dedupWindowSec: 60,
      event: { kind: "down", action: "open" },
    });
    assert.deepEqual(deliveries.map((item) => [item.channel, item.status]), [["webhook", "sent"], ["bot", "sent"]]);
  }
  assert.deepEqual(urls, [webhook, process.env.ALERT_BOT_URL, webhook, process.env.ALERT_BOT_URL]);
});

test("辅助可达性飞书卡片标明实际检查范围，事件流保留业务端口", async (t) => {
  const { db, schema } = await import("@/lib/db");
  const { sendAlert } = await import("@/lib/alerts");
  const [target] = await db.insert(schema.targets).values({
    name: "远程接入", host: "service.example.invalid", port: 2222, createdAt: 1,
  }).returning();
  process.env.ALERT_FEISHU_WEBHOOK_URL = "https://feishu.example.invalid/hook";
  process.env.ALERT_PANEL_URL = "https://panel.example.invalid/";
  t.after(async () => {
    delete process.env.ALERT_FEISHU_WEBHOOK_URL;
    delete process.env.ALERT_PANEL_URL;
    await db.delete(schema.targets).where(eq(schema.targets.id, target.id));
  });
  const messages: string[] = [];
  t.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    messages.push(String(init?.body));
    return Response.json({ code: 0 });
  });
  for (const action of ["open", "escalate", "resolved"] as const) {
    const dedupKey = `gfw:${action}:93`;
    const [delivery] = await sendAlert({
      title: "辅助检查", body: "检查结果", dedupKey, dedupWindowSec: 60,
      event: { kind: "gfw", action, incidentId: 93, target },
      feishu: { eventName: "辅助检查", durationSec: 60, detail: "检查结果" },
    }, { channels: ["feishu"] });
    assert.equal(delivery.status, "sent");
    const card = JSON.parse(messages.at(-1)!).card;
    const facts = card.elements[2].text.content;
    assert.match(facts, /域名 \/ IP：service\.example\.invalid\n辅助检查：TCP 80\/443、HTTP 80、HTTPS 443 和 ICMP/);
    assert.doesNotMatch(facts, /:2222/);
    assert.equal(card.elements[3].actions[0].url, `https://panel.example.invalid/targets/${target.id}#reachability`);
    const [row] = await db.select().from(schema.notificationOutbox).where(eq(schema.notificationOutbox.dedupKey, dedupKey));
    assert.equal(JSON.parse(row.payload).target.port, 2222);
  }
});

test("辅助检查不可达时首告和升级不误报业务端口故障，结构化通知仍保留目标端口和事件号", async (t) => {
  const { db, schema } = await import("@/lib/db");
  const { reconcileGfwIncident } = await import("@/lib/jobs/gfw");
  const { classifyGfw } = await import("@/lib/probes/classify");
  let now = 1_800_000_000;
  t.mock.method(Date, "now", () => now * 1000);
  const [target] = await db.insert(schema.targets).values({
    name: "远程接入", host: "service.example.invalid", port: 2222, alertEscalationSteps: "30", createdAt: now,
  }).returning();
  process.env.ALERT_FEISHU_WEBHOOK_URL = "https://feishu.example.invalid/hook";
  t.after(async () => {
    delete process.env.ALERT_FEISHU_WEBHOOK_URL;
    await db.delete(schema.targets).where(eq(schema.targets.id, target.id));
  });
  const messages: string[] = [];
  t.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    messages.push(String(init?.body));
    return Response.json({ code: 0 });
  });
  const evidence = ["tcp:80", "tcp:443", "http", "https", "icmp"].map((name) => ({
    name, ok: false, latencyMs: null, error: "ENETUNREACH",
  }));
  const sample = { targetId: target.id, verdict: classifyGfw(evidence), evidence: JSON.stringify(evidence) };
  await db.insert(schema.gfwChecks).values([3600, 1800, 0].map((age) => ({ ...sample, ts: now - age })));
  await reconcileGfwIncident(target, now);
  const [incident] = await db.select().from(schema.incidents).where(eq(schema.incidents.targetId, target.id));
  assert.match(incident.summary, /辅助检查.*超时或不可达/);
  now += 1800;
  await db.insert(schema.gfwChecks).values({ ...sample, ts: now });
  await reconcileGfwIncident(target, now);

  const outbox = schema.notificationOutbox;
  const rows = await db.select().from(outbox).where(eq(outbox.targetId, target.id)).orderBy(outbox.id);
  assert.deepEqual(rows.map((row) => row.dedupKey), [`gfw:open:${incident.id}`, `gfw:escalate:${incident.id}:L1`]);
  for (const row of rows) {
    assert.match(row.body, /辅助检查.*超时或不可达/);
    assert.doesNotMatch(row.body, /:2222|全部超时/);
    const payload = JSON.parse(row.payload);
    assert.equal(payload.target.port, 2222);
    assert.equal(payload.incidentId, incident.id);
    assert.equal(payload.id, row.dedupKey);
  }
  assert.equal(messages.length, 2);
  assert.match(messages[1], /辅助可达性异常.*超时或不可达/);
  assert.doesNotMatch(messages[1], /:2222|全部超时/);
});
