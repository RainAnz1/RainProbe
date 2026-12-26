import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";

// 必须在动态导入 db 模块之前设置 DATA_DIR（模块初始化时读取一次）
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "server-ssl-notify-bot-"));
process.env.DATABASE_TYPE = "sqlite";

type AlertsModule = typeof import("@/lib/alerts");
type NotifyBotModule = typeof import("@/lib/notify-bot");
type DbModule = typeof import("@/lib/db");
type RouteModule = typeof import("@/app/api/integrations/notifications/route");

describe("对外通知机器人对接", () => {
  const originalFetch = globalThis.fetch;
  const envKeys = [
    "ALERT_BOT_URL",
    "ALERT_BOT_SECRET",
    "ALERT_BOT_PULL_TOKEN",
    "ALERT_TELEGRAM_BOT_TOKEN",
    "ALERT_TELEGRAM_CHAT_ID",
    "ALERT_WEBHOOK_URL",
    "ALERT_WEBHOOK_SECRET",
    "ALERT_FEISHU_WEBHOOK_URL",
    "ALERT_FEISHU_SECRET",
    "ALERT_SMTP_HOST",
  ];
  const originalEnv: Record<string, string | undefined> = {};

  let sendAlert: AlertsModule["sendAlert"];
  let sendTargetAlert: AlertsModule["sendTargetAlert"];
  let alertChannelStatuses: AlertsModule["alertChannelStatuses"];
  let listNotifications: NotifyBotModule["listNotifications"];
  let db: DbModule["db"];
  let schema: DbModule["schema"];
  let GET: RouteModule["GET"];

  function clearAlertEnv() {
    for (const key of envKeys) delete process.env[key];
  }

  before(async () => {
    for (const key of envKeys) originalEnv[key] = process.env[key];
    clearAlertEnv();
    const alerts = await import("@/lib/alerts");
    sendAlert = alerts.sendAlert;
    sendTargetAlert = alerts.sendTargetAlert;
    alertChannelStatuses = alerts.alertChannelStatuses;
    listNotifications = (await import("@/lib/notify-bot")).listNotifications;
    const dbMod = await import("@/lib/db");
    db = dbMod.db;
    schema = dbMod.schema;
    GET = (await import("@/app/api/integrations/notifications/route")).GET;
  });

  after(() => {
    for (const key of envKeys) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
    globalThis.fetch = originalFetch;
  });

  async function insertTarget(name: string): Promise<number> {
    const now = Math.floor(Date.now() / 1000);
    const [row] = await db
      .insert(schema.targets)
      .values({
        name,
        host: "notify.example.com",
        port: 8443,
        kind: "domain",
        groupName: "",
        checkMethod: "tcp",
        enabled: true,
        sslMonitor: true,
        createdAt: now,
      })
      .returning({ id: schema.targets.id });
    return row.id;
  }

  test("一个推送渠道都没配置时事件仍写入事件流", async () => {
    clearAlertEnv();
    const beforeCount = (await listNotifications(0, 200)).notifications.length;
    const deliveries = await sendAlert({
      title: "标题",
      body: "正文",
      dedupKey: `outbox:no-channel:${Date.now()}`,
      dedupWindowSec: 60,
      event: { kind: "down", action: "open", incidentId: 1 },
    });
    assert.deepEqual(deliveries, []);
    assert.equal((await listNotifications(0, 200)).notifications.length, beforeCount + 1);
  });

  test("没有 event 元数据的告警不入事件流", async () => {
    clearAlertEnv();
    const beforeCount = (await listNotifications(0, 200)).notifications.length;
    await sendAlert({
      title: "无结构化元数据",
      body: "正文",
      dedupKey: `outbox:no-event:${Date.now()}`,
      dedupWindowSec: 60,
    });
    assert.equal((await listNotifications(0, 200)).notifications.length, beforeCount);
  });

  test("事件流按 dedupWindowSec 去重", async () => {
    clearAlertEnv();
    const dedupKey = `outbox:dedup:${Date.now()}`;
    const msg = {
      title: "重复事件",
      body: "正文",
      dedupKey,
      dedupWindowSec: 3600,
      event: { kind: "down" as const, action: "open" as const, incidentId: 2 },
    };
    const beforeCount = (await listNotifications(0, 500)).notifications.length;
    await sendAlert(msg);
    await sendAlert(msg);
    await sendAlert(msg);
    assert.equal((await listNotifications(0, 500)).notifications.length, beforeCount + 1);
  });

  test("载荷字段完整，id 即去重键，并带目标上下文", async () => {
    clearAlertEnv();
    const targetId = await insertTarget("载荷目标");
    await db.insert(schema.incidents).values({ id: 77, targetId, kind: "down", summary: "探测失败", startedAt: 1 });
    const target = (await db.select().from(schema.targets)).find((t) => t.id === targetId)!;
    const dedupKey = `down:open:${targetId}`;

    const beforeCursor = (await listNotifications(0, 500)).nextCursor;
    await sendTargetAlert(target, "down", {
      title: "🔴 载荷目标 不可用",
      body: "notify.example.com:8443 连续 3 次探测失败",
      dedupKey,
      dedupWindowSec: 3600,
      event: { kind: "down", action: "open", incidentId: 77 },
      feishu: { eventName: "不可用", durationSec: 0, detail: "飞书卡片明细" },
    });

    const { notifications } = await listNotifications(beforeCursor, 10);
    assert.equal(notifications.length, 1);
    const payload = notifications[0].payload;
    assert.equal(payload.version, 1);
    assert.equal(payload.id, dedupKey);
    assert.equal(payload.kind, "down");
    assert.ok(!("feishu" in payload));
    assert.equal(payload.action, "open");
    assert.equal(payload.severity, "critical");
    assert.equal(payload.level, null);
    assert.equal(payload.incidentId, 77);
    assert.equal(payload.target?.id, targetId);
    assert.equal(payload.target?.host, "notify.example.com");
    assert.equal(payload.target?.port, 8443);
    assert.equal(payload.source.app, "server-ssl");
    assert.equal(typeof payload.ts, "number");
  });

  test("恢复通知严重程度为 recovery，升级通知带等级", async () => {
    clearAlertEnv();
    const start = (await listNotifications(0, 500)).nextCursor;
    await sendAlert({
      title: "恢复",
      body: "正文",
      dedupKey: `down:resolved:${Date.now()}`,
      dedupWindowSec: 0,
      event: { kind: "down", action: "resolved", incidentId: 3 },
    });
    await sendAlert({
      title: "升级",
      body: "正文",
      dedupKey: `down:escalate:${Date.now()}:L2`,
      dedupWindowSec: 0,
      event: { kind: "down", action: "escalate", level: 2, incidentId: 3, severity: "critical" },
    });
    const { notifications } = await listNotifications(start, 10);
    assert.equal(notifications.length, 2);
    assert.equal(notifications[0].payload.severity, "recovery");
    assert.equal(notifications[1].payload.action, "escalate");
    assert.equal(notifications[1].payload.level, 2);
  });

  test("推送渠道发出结构化载荷，签名可用原始请求体复算", async () => {
    clearAlertEnv();
    process.env.ALERT_BOT_URL = "https://bot.example.com/hook/secret-path";
    process.env.ALERT_BOT_SECRET = "bot-secret";

    let capturedBody = "";
    let capturedHeaders: Record<string, string> = {};
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      capturedBody = String(init.body);
      capturedHeaders = init.headers as Record<string, string>;
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    try {
      const results = await sendAlert({
        title: "推送标题",
        body: "推送正文",
        dedupKey: `bot:push:${Date.now()}`,
        dedupWindowSec: 0,
        event: { kind: "gfw", action: "open", incidentId: 9 },
      });
      assert.equal(results.length, 1);
      assert.equal(results[0].channel, "bot");
      assert.equal(results[0].status, "sent");

      const parsed = JSON.parse(capturedBody);
      assert.equal(parsed.kind, "gfw");
      assert.equal(parsed.severity, "warning");
      assert.equal(parsed.title, "推送标题");

      const timestamp = capturedHeaders["X-Server-SSL-Timestamp"];
      assert.ok(timestamp, "缺少时间戳头");
      const expected = `sha256=${createHmac("sha256", "bot-secret").update(`${timestamp}.${capturedBody}`).digest("hex")}`;
      assert.equal(capturedHeaders["X-Server-SSL-Signature"], expected);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("推送失败的错误信息不泄露地址或密钥", async () => {
    clearAlertEnv();
    process.env.ALERT_BOT_URL = "https://bot.example.com/hook/secret-path";
    process.env.ALERT_BOT_SECRET = "bot-secret";
    globalThis.fetch = (async () => {
      throw new Error("connect ECONNREFUSED https://bot.example.com/hook/secret-path");
    }) as typeof fetch;

    try {
      const results = await sendAlert({
        title: "失败推送",
        body: "正文",
        dedupKey: `bot:fail:${Date.now()}`,
        dedupWindowSec: 0,
        event: { kind: "down", action: "open", incidentId: 4 },
      });
      assert.equal(results[0].status, "failed");
      const error = results[0].error ?? "";
      assert.ok(!error.includes("secret-path"), `错误信息泄露地址: ${error}`);
      assert.ok(!error.includes("bot-secret"), `错误信息泄露密钥: ${error}`);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("渠道状态只暴露配置与签名状态，不含地址", () => {
    clearAlertEnv();
    process.env.ALERT_BOT_URL = "https://bot.example.com/hook/secret-path";
    process.env.ALERT_BOT_SECRET = "bot-secret";
    const bot = alertChannelStatuses().find((c) => c.id === "bot");
    assert.ok(bot, "缺少 bot 渠道");
    assert.equal(bot.ready, true);
    assert.equal(bot.signed, true);
    assert.ok(!JSON.stringify(bot).includes("secret-path"));
    assert.ok(!JSON.stringify(bot).includes("bot-secret"));
    clearAlertEnv();
  });

  test("拉取接口未配置令牌时返回 404", async () => {
    clearAlertEnv();
    const res = await GET(new Request("http://localhost/api/integrations/notifications"));
    assert.equal(res.status, 404);
  });

  test("拉取接口令牌错误或缺失时返回 401", async () => {
    clearAlertEnv();
    process.env.ALERT_BOT_PULL_TOKEN = "correct-pull-token";
    try {
      const missing = await GET(new Request("http://localhost/api/integrations/notifications"));
      assert.equal(missing.status, 401);
      const wrong = await GET(
        new Request("http://localhost/api/integrations/notifications", {
          headers: { authorization: "Bearer wrong-pull-token!!" },
        }),
      );
      assert.equal(wrong.status, 401);
      // 长度不同也必须走同一条拒绝路径，不能抛异常
      const short = await GET(
        new Request("http://localhost/api/integrations/notifications", {
          headers: { authorization: "Bearer x" },
        }),
      );
      assert.equal(short.status, 401);
    } finally {
      clearAlertEnv();
    }
  });

  test("拉取接口按游标增量返回并给出 nextCursor", async () => {
    clearAlertEnv();
    process.env.ALERT_BOT_PULL_TOKEN = "correct-pull-token";
    const headers = { authorization: "Bearer correct-pull-token" };
    try {
      const start = (await listNotifications(0, 500)).nextCursor;
      await sendAlert({
        title: "游标一",
        body: "正文",
        dedupKey: `cursor:1:${Date.now()}`,
        dedupWindowSec: 0,
        event: { kind: "ssl", action: "open", incidentId: 5 },
      });
      await sendAlert({
        title: "游标二",
        body: "正文",
        dedupKey: `cursor:2:${Date.now()}`,
        dedupWindowSec: 0,
        event: { kind: "ssl", action: "open", incidentId: 6 },
      });

      const first = await GET(
        new Request(`http://localhost/api/integrations/notifications?since=${start}&limit=1`, { headers }),
      );
      assert.equal(first.status, 200);
      const firstBody = (await first.json()) as {
        notifications: Array<{ title: string }>;
        nextCursor: number;
        serverTime: number;
      };
      assert.equal(firstBody.notifications.length, 1);
      assert.equal(firstBody.notifications[0].title, "游标一");
      assert.ok(firstBody.nextCursor > start);
      assert.equal(typeof firstBody.serverTime, "number");

      const second = await GET(
        new Request(
          `http://localhost/api/integrations/notifications?since=${firstBody.nextCursor}&limit=10`,
          { headers },
        ),
      );
      const secondBody = (await second.json()) as { notifications: Array<{ title: string }> };
      assert.equal(secondBody.notifications.length, 1);
      assert.equal(secondBody.notifications[0].title, "游标二");

      // since=latest 首次接入跳过历史
      const latest = await GET(
        new Request("http://localhost/api/integrations/notifications?since=latest", { headers }),
      );
      const latestBody = (await latest.json()) as { notifications: unknown[]; nextCursor: number };
      assert.equal(latestBody.notifications.length, 0);
      assert.ok(latestBody.nextCursor >= firstBody.nextCursor);

      const bad = await GET(
        new Request("http://localhost/api/integrations/notifications?since=abc", { headers }),
      );
      assert.equal(bad.status, 400);
    } finally {
      clearAlertEnv();
    }
  });

  // docs/integrations.md 是飞书机器人等接收端照着实现的契约。主机告警的载荷形态与
  // 目标告警不同（target 为 null、上下文在 node、关联 id 在 hostAlertId），
  // 这三点缺一个接收端就会渲染出空卡片或无法合并 resolved 消息。
  test("主机告警载荷带 node 与 hostAlertId，且 target 为 null", async () => {
    clearAlertEnv();
    const beforeCursor = (await listNotifications(0, 500)).nextCursor;

    await sendAlert({
      title: "⚠️ 主机告警：磁盘使用率超限",
      body: "香港节点 磁盘使用率 93%，超过阈值 90%",
      dedupKey: `host:disk:open:${Date.now()}`,
      dedupWindowSec: 3600,
      event: {
        kind: "host",
        action: "open",
        node: { id: "hk-1", name: "香港节点", region: "HK" },
        hostAlertId: 31,
      },
    });

    const { notifications } = await listNotifications(beforeCursor, 10);
    assert.equal(notifications.length, 1);
    const payload = notifications[0].payload;
    assert.equal(payload.kind, "host");
    assert.equal(payload.target, null, "主机告警没有监测目标");
    assert.deepEqual(payload.node, { id: "hk-1", name: "香港节点", region: "HK" });
    assert.equal(payload.incidentId, null, "主机告警不挂在 incidents 表上");
    assert.equal(payload.hostAlertId, 31, "缺少 hostAlertId 则 resolved 无法合并到原卡片");
    assert.equal(payload.severity, "warning");
  });

  // 契约承诺「只增字段不删字段」，接收端会按固定键名取值。
  test("目标告警载荷保留 node / hostAlertId 键，值为 null", async () => {
    clearAlertEnv();
    const targetId = await insertTarget("契约键名目标");
    await db.insert(schema.incidents).values({ id: 4242, targetId, kind: "down", summary: "探测失败", startedAt: 1 });
    const target = (await db.select().from(schema.targets)).find((t) => t.id === targetId)!;
    const beforeCursor = (await listNotifications(0, 500)).nextCursor;

    await sendTargetAlert(target, "down", {
      title: "🔴 契约键名目标 不可用",
      body: "探测失败",
      dedupKey: `down:open:contract:${targetId}`,
      dedupWindowSec: 3600,
      event: { kind: "down", action: "open", incidentId: 4242 },
      feishu: { eventName: "不可用", durationSec: 0, detail: "飞书卡片明细" },
    });

    const { notifications } = await listNotifications(beforeCursor, 10);
    assert.equal(notifications.length, 1);
    const payload = notifications[0].payload;
    assert.ok("node" in payload, "node 必须始终存在");
    assert.ok("hostAlertId" in payload, "hostAlertId 必须始终存在");
    assert.equal(payload.node, null);
    assert.equal(payload.hostAlertId, null);
    assert.equal(payload.incidentId, 4242);
    assert.equal(payload.target?.host, "notify.example.com");
  });
});
