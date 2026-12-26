import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, after, before, describe } from "node:test";
import { eq, and } from "drizzle-orm";

process.env.DATABASE_TYPE = "sqlite";
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "server-ssl-feishu-"));
for (const key of Object.keys(process.env)) if (key.startsWith("ALERT_")) delete process.env[key];

function startMockServer(handler: (req: { body: string; headers: Record<string, string | undefined> }, res: { writeHead: (code: number, headers?: Record<string, string>) => void; end: (body: string) => void }) => void): Promise<{ url: string; server: Server }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => { body += chunk.toString(); });
      req.on("end", () => {
        handler(
          { body, headers: req.headers as Record<string, string | undefined> },
          { writeHead: (code, hdrs) => res.writeHead(code, hdrs), end: (responseBody) => res.end(responseBody) },
        );
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (addr && typeof addr === "object") {
        resolve({ url: `http://127.0.0.1:${addr.port}`, server });
      }
    });
  });
}

describe("飞书告警渠道", () => {
  const originalFetch = globalThis.fetch;
  const originalEnv: Record<string, string | undefined> = {};
  const envKeys = [
    "ALERT_FEISHU_WEBHOOK_URL", "ALERT_FEISHU_SECRET",
    "ALERT_TELEGRAM_BOT_TOKEN", "ALERT_TELEGRAM_CHAT_ID",
    "ALERT_WEBHOOK_URL", "ALERT_WEBHOOK_SECRET",
  ];

  function saveEnv() {
    for (const key of envKeys) originalEnv[key] = process.env[key];
  }
  function restoreEnv() {
    for (const key of envKeys) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
  }
  function clearAlertEnv() {
    for (const key of envKeys) delete process.env[key];
  }

  before(() => { saveEnv(); });
  after(() => { restoreEnv(); globalThis.fetch = originalFetch; });

  test("未签名发送成功", async () => {
    clearAlertEnv();
    const captured: string[] = [];
    const { url, server } = await startMockServer((req, res) => {
      captured.push(req.body);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, msg: "success" }));
    });
    try {
      process.env.ALERT_FEISHU_WEBHOOK_URL = `${url}/hook/test`;
      const { sendTestAlert, alertChannelStatuses } = await import("@/lib/alerts");
      const statuses = alertChannelStatuses();
      const feishuStatus = statuses.find((s) => s.id === "feishu");
      assert.equal(feishuStatus?.ready, true);
      assert.equal(feishuStatus?.signed, false);

      const result = await sendTestAlert("feishu");
      assert.equal(result.status, "sent");
      assert.equal(captured.length, 1);
      const parsed = JSON.parse(captured[0]);
      assert.equal(parsed.msg_type, "interactive");
      assert.ok(parsed.card?.header?.title?.content);
      assert.equal(parsed.timestamp, undefined);
      assert.equal(parsed.sign, undefined);
    } finally {
      server.close();
    }
  });

  test("签名发送成功及签名格式", async () => {
    clearAlertEnv();
    const captured: string[] = [];
    const { url, server } = await startMockServer((req, res) => {
      captured.push(req.body);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, msg: "success" }));
    });
    try {
      process.env.ALERT_FEISHU_WEBHOOK_URL = `${url}/hook/test`;
      process.env.ALERT_FEISHU_SECRET = "test-feishu-secret";
      const { sendTestAlert, alertChannelStatuses } = await import("@/lib/alerts");
      const feishuStatus = alertChannelStatuses().find((s) => s.id === "feishu");
      assert.equal(feishuStatus?.signed, true);

      const result = await sendTestAlert("feishu");
      assert.equal(result.status, "sent");
      assert.equal(captured.length, 1);
      const parsed = JSON.parse(captured[0]);
      assert.ok(parsed.timestamp);
      assert.ok(parsed.sign);
      const stringToSign = `${parsed.timestamp}\n${"test-feishu-secret"}`;
      const expected = createHmac("sha256", stringToSign).update("").digest("base64");
      assert.equal(parsed.sign, expected);
    } finally {
      server.close();
    }
  });

  test("HTTP 错误", async () => {
    clearAlertEnv();
    const { url, server } = await startMockServer((_req, res) => {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 500, msg: "server error" }));
    });
    try {
      process.env.ALERT_FEISHU_WEBHOOK_URL = `${url}/hook/test`;
      const { sendTestAlert } = await import("@/lib/alerts");
      const result = await sendTestAlert("feishu");
      assert.equal(result.status, "failed");
      assert.ok(result.error?.includes("HTTP 500"));
    } finally {
      server.close();
    }
  });

  test("HTTP 200 但飞书业务码失败", async () => {
    clearAlertEnv();
    const { url, server } = await startMockServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 19021, msg: "sign match fail or timestamp is not within one hour from current time" }));
    });
    try {
      process.env.ALERT_FEISHU_WEBHOOK_URL = `${url}/hook/test`;
      const { sendTestAlert } = await import("@/lib/alerts");
      const result = await sendTestAlert("feishu");
      assert.equal(result.status, "failed");
      assert.ok(result.error?.includes("飞书业务错误"));
      assert.ok(result.error?.includes("19021"));
    } finally {
      server.close();
    }
  });

  test("非法 JSON 响应", async () => {
    clearAlertEnv();
    const { url, server } = await startMockServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("not json at all");
    });
    try {
      process.env.ALERT_FEISHU_WEBHOOK_URL = `${url}/hook/test`;
      const { sendTestAlert } = await import("@/lib/alerts");
      const result = await sendTestAlert("feishu");
      assert.equal(result.status, "failed");
      assert.ok(result.error?.includes("合法 JSON"));
    } finally {
      server.close();
    }
  });

  test("网络失败", async () => {
    clearAlertEnv();
    process.env.ALERT_FEISHU_WEBHOOK_URL = "http://127.0.0.1:1/hook/unreachable";
    const { sendTestAlert } = await import("@/lib/alerts");
    const result = await sendTestAlert("feishu");
    assert.equal(result.status, "failed");
    assert.ok(result.error?.includes("飞书网络错误") || result.error?.includes("飞书请求超时"));
    assert.ok(!result.error?.includes("127.0.0.1:1/hook/unreachable"));
  });

  test("飞书和其他渠道独立去重", async () => {
    clearAlertEnv();
    let feishuCalled = 0;
    globalThis.fetch = async (input) => {
      const inputUrl = String(input);
      if (inputUrl.includes("telegram")) return new Response("ok", { status: 200 });
      if (inputUrl.includes("feishu-hook")) {
        feishuCalled++;
        return new Response(JSON.stringify({ code: 0, msg: "success" }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      throw new Error(`unexpected URL ${inputUrl}`);
    };
    try {
      process.env.ALERT_TELEGRAM_BOT_TOKEN = "test-tg-token";
      process.env.ALERT_TELEGRAM_CHAT_ID = "test-chat";
      process.env.ALERT_FEISHU_WEBHOOK_URL = "https://feishu-hook.test/hook/x";
      const { sendAlert } = await import("@/lib/alerts");
      const msg = { title: "test", body: "body", dedupKey: "feishu-dedup:1", dedupWindowSec: 3600 };
      const first = await sendAlert(msg);
      const telegramResult = first.find((r) => r.channel === "telegram");
      const feishuResult = first.find((r) => r.channel === "feishu");
      assert.equal(telegramResult?.status, "sent");
      assert.equal(feishuResult?.status, "sent");
      assert.equal(feishuCalled, 1);

      const second = await sendAlert(msg);
      const telegramSecond = second.find((r) => r.channel === "telegram");
      const feishuSecond = second.find((r) => r.channel === "feishu");
      assert.equal(telegramSecond?.status, "skipped_success");
      assert.equal(feishuSecond?.status, "skipped_success");
      assert.equal(feishuCalled, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("失败退避及到期重试", async () => {
    clearAlertEnv();
    let callCount = 0;
    globalThis.fetch = async () => {
      callCount++;
      return new Response(JSON.stringify({ code: 19001, msg: "token invalid" }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    try {
      process.env.ALERT_FEISHU_WEBHOOK_URL = "https://feishu-hook.test/hook/x";
      const { sendAlert } = await import("@/lib/alerts");
      const { db, schema } = await import("@/lib/db");
      const msg = { title: "test", body: "body", dedupKey: "feishu-backoff:1", dedupWindowSec: 3600 };

      const first = await sendAlert(msg);
      const feishuFirst = first.find((r) => r.channel === "feishu");
      assert.equal(feishuFirst?.status, "failed");
      assert.equal(feishuFirst?.attempt, 1);
      assert.ok(feishuFirst?.nextRetryAt);
      assert.equal(callCount, 1);

      const deferred = await sendAlert(msg);
      const feishuDeferred = deferred.find((r) => r.channel === "feishu");
      assert.equal(feishuDeferred?.status, "deferred");
      assert.equal(callCount, 1);

      db.update(schema.alertsLog)
        .set({ nextRetryAt: Math.floor(Date.now() / 1000) - 1 })
        .where(and(eq(schema.alertsLog.channel, "feishu"), eq(schema.alertsLog.dedupKey, "feishu-backoff:1")))
        .run();
      const retry = await sendAlert(msg);
      const feishuRetry = retry.find((r) => r.channel === "feishu");
      assert.equal(feishuRetry?.status, "failed");
      assert.equal(feishuRetry?.attempt, 2);
      assert.equal(callCount, 2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("渠道状态 API 不泄露敏感配置", async () => {
    clearAlertEnv();
    process.env.ALERT_FEISHU_WEBHOOK_URL = "https://open.feishu.cn/open-apis/bot/v2/hook/secret-token-xxx";
    process.env.ALERT_FEISHU_SECRET = "my-signing-secret-123";
    const { alertChannelStatuses } = await import("@/lib/alerts");
    const statuses = alertChannelStatuses();
    const feishu = statuses.find((s) => s.id === "feishu");
    assert.ok(feishu);
    const serialized = JSON.stringify(feishu);
    assert.ok(!serialized.includes("secret-token-xxx"));
    assert.ok(!serialized.includes("my-signing-secret-123"));
    assert.ok(!serialized.includes("open.feishu.cn"));
    assert.equal(feishu!.ready, true);
    assert.equal(feishu!.signed, true);
    assert.equal(feishu!.detail, "Webhook 地址已配置");
  });

  test("管理员测试通知权限（sendTestAlert 使用 bypassDedup）", async () => {
    clearAlertEnv();
    let callCount = 0;
    globalThis.fetch = async () => {
      callCount++;
      return new Response(JSON.stringify({ code: 0, msg: "success" }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    try {
      process.env.ALERT_FEISHU_WEBHOOK_URL = "https://feishu-hook.test/hook/x";
      const { sendTestAlert } = await import("@/lib/alerts");
      const r1 = await sendTestAlert("feishu");
      assert.equal(r1.status, "sent");
      const r2 = await sendTestAlert("feishu");
      assert.equal(r2.status, "sent");
      assert.equal(callCount, 2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("错误信息不包含 Webhook 地址或凭据", async () => {
    clearAlertEnv();
    globalThis.fetch = async () => {
      throw new Error("connect ECONNREFUSED https://open.feishu.cn/open-apis/bot/v2/hook/secret123");
    };
    try {
      process.env.ALERT_FEISHU_WEBHOOK_URL = "https://open.feishu.cn/open-apis/bot/v2/hook/secret123";
      process.env.ALERT_FEISHU_SECRET = "my-secret";
      const { sendTestAlert } = await import("@/lib/alerts");
      const result = await sendTestAlert("feishu");
      assert.equal(result.status, "failed");
      assert.ok(result.error);
      assert.ok(!result.error!.includes("secret123"));
      assert.ok(!result.error!.includes("my-secret"));
      assert.ok(!result.error!.includes("open.feishu.cn"));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("飞书测试卡片统一字段顺序，快照时间固定为北京时间", async (t) => {
    t.mock.method(Date, "now", () => Date.parse("2026-11-20T06:02:03Z"));
    clearAlertEnv();
    const captured: string[] = [];
    globalThis.fetch = async (_input, init) => {
      captured.push(String(init?.body ?? ""));
      return new Response(JSON.stringify({ code: 0, msg: "success" }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    try {
      process.env.ALERT_FEISHU_WEBHOOK_URL = "https://feishu-hook.test/hook/x";
      const { sendTestAlert } = await import("@/lib/alerts");
      await sendTestAlert("feishu");
      assert.equal(captured.length, 1);
      const parsed = JSON.parse(captured[0]);
      assert.equal(parsed.msg_type, "interactive");
      assert.equal(parsed.card.header.title.content, "【测试】 · RainProbe 飞书测试通知");
      assert.equal(parsed.card.header.template, "blue");
      assert.deepEqual(parsed.card.elements[3].elements, [{ tag: "plain_text", content: "RainProbe · Server SSL" }]);
      assert.match(parsed.card.elements[0].text.content, /面板可以向当前飞书群发送告警/);
      assert.equal(parsed.card.elements[2].text.content, "快照时间：2026/11/20 14:02:03（北京时间）");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("StatusCode 兼容格式也视为成功", async () => {
    clearAlertEnv();
    globalThis.fetch = async () => {
      return new Response(JSON.stringify({ Extra: null, StatusCode: 0, StatusMessage: "success" }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    try {
      process.env.ALERT_FEISHU_WEBHOOK_URL = "https://feishu-hook.test/hook/x";
      const { sendTestAlert } = await import("@/lib/alerts");
      const result = await sendTestAlert("feishu");
      assert.equal(result.status, "sent");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
