import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { eq } from "drizzle-orm";

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "server-ssl-alerts-"));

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
