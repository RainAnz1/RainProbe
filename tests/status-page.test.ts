import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { before, test } from "node:test";

// 必须在动态导入 db 模块之前设置 DATA_DIR（模块初始化时读取一次）
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "server-ssl-status-"));

type DbModule = typeof import("@/lib/db");
type StatusPageModule = typeof import("@/lib/status-page");
type AnnouncementsModule = typeof import("@/lib/announcements");

let db: DbModule["db"];
let schema: DbModule["schema"];
let statusPage: StatusPageModule;
let announcements: AnnouncementsModule;

before(async () => {
  const dbMod = await import("@/lib/db");
  db = dbMod.db;
  schema = dbMod.schema;
  statusPage = await import("@/lib/status-page");
  announcements = await import("@/lib/announcements");
});

test("dayKey: 固定按 UTC+8 分桶，与 SQLite 的 '+8 hours' 一致", () => {
  // 2024-01-01T15:59:59Z 即 UTC+8 的 2024-01-01 23:59:59
  assert.equal(statusPage.dayKey(Date.UTC(2024, 0, 1, 15, 59, 59) / 1000), "2024-01-01");
  assert.equal(statusPage.dayKey(Date.UTC(2024, 0, 1, 16, 0, 0) / 1000), "2024-01-02");
});

test("fillDailySeries: 补齐缺失日期为空档而不是压缩", () => {
  const now = Date.UTC(2024, 0, 10, 3, 0, 0) / 1000;
  const series = statusPage.fillDailySeries(
    [
      { date: "2024-01-10", okCount: 288, total: 288 },
      { date: "2024-01-08", okCount: 144, total: 288 },
    ],
    3,
    now,
  );
  assert.deepEqual(
    series.map((day) => day.date),
    ["2024-01-08", "2024-01-09", "2024-01-10"],
  );
  assert.equal(series[0].uptime, 50);
  // 没有数据的一天必须是 null，不能当成 100% 正常
  assert.equal(series[1].uptime, null);
  assert.equal(series[1].total, 0);
  assert.equal(series[2].uptime, 100);
});

test("fillDailySeries: 可用率保留一位小数", () => {
  const now = Date.UTC(2024, 0, 10, 3, 0, 0) / 1000;
  const [day] = statusPage.fillDailySeries([{ date: "2024-01-10", okCount: 2, total: 3 }], 1, now);
  assert.equal(day.uptime, 66.7);
});

test("barToneOf: 按可用率分档，无数据显示空档", () => {
  const bucket = (uptime: number | null) => ({ date: "2024-01-01", okCount: 0, total: 0, uptime });
  assert.equal(statusPage.barToneOf(bucket(100)), "ok");
  assert.equal(statusPage.barToneOf(bucket(99.9)), "ok");
  assert.equal(statusPage.barToneOf(bucket(99)), "partial");
  assert.equal(statusPage.barToneOf(bucket(94.9)), "bad");
  assert.equal(statusPage.barToneOf(bucket(null)), "empty");
});

test("overallStatusOf: pending 不参与判断", () => {
  const { overallStatusOf } = statusPage;
  assert.equal(overallStatusOf([]), "unknown");
  assert.equal(overallStatusOf(["pending", "pending"]), "unknown");
  assert.equal(overallStatusOf(["up", "pending"]), "operational");
  assert.equal(overallStatusOf(["up", "degraded"]), "degraded");
  assert.equal(overallStatusOf(["up", "down"]), "degraded");
  assert.equal(overallStatusOf(["down", "down"]), "major_outage");
  assert.equal(overallStatusOf(["down", "pending"]), "major_outage");
});

test("getStatusPageConfig: 默认开启，只有显式 false 才关闭", () => {
  const savedEnabled = process.env.STATUS_PAGE_ENABLED;
  const savedTitle = process.env.STATUS_PAGE_TITLE;
  try {
    delete process.env.STATUS_PAGE_ENABLED;
    delete process.env.STATUS_PAGE_TITLE;
    assert.equal(statusPage.getStatusPageConfig().enabled, true);
    assert.equal(statusPage.getStatusPageConfig().title, "服务状态");
    process.env.STATUS_PAGE_ENABLED = "false";
    assert.equal(statusPage.getStatusPageConfig().enabled, false);
    process.env.STATUS_PAGE_TITLE = "  小雨工作室状态  ";
    assert.equal(statusPage.getStatusPageConfig().title, "小雨工作室状态");
  } finally {
    if (savedEnabled === undefined) delete process.env.STATUS_PAGE_ENABLED;
    else process.env.STATUS_PAGE_ENABLED = savedEnabled;
    if (savedTitle === undefined) delete process.env.STATUS_PAGE_TITLE;
    else process.env.STATUS_PAGE_TITLE = savedTitle;
  }
});

test("isAnnouncementActive: 草稿、未生效和已过期都不展示", () => {
  const { isAnnouncementActive } = announcements;
  const base = { published: true, startsAt: 100, endsAt: null as number | null };
  assert.equal(isAnnouncementActive(base, 100), true);
  assert.equal(isAnnouncementActive(base, 99), false);
  assert.equal(isAnnouncementActive({ ...base, published: false }, 200), false);
  assert.equal(isAnnouncementActive({ ...base, endsAt: 200 }, 199), true);
  assert.equal(isAnnouncementActive({ ...base, endsAt: 200 }, 200), false);
});

test("validateAnnouncementInput: 标题、时间和类型校验", () => {
  const { validateAnnouncementInput } = announcements;
  const ok = validateAnnouncementInput(
    { title: "  计划内维护  ", body: " 影响范围有限 ", severity: "maintenance", endsAt: 2000 },
    1000,
  );
  assert.ok(ok.ok);
  assert.equal(ok.value.title, "计划内维护");
  assert.equal(ok.value.body, "影响范围有限");
  assert.equal(ok.value.startsAt, 1000, "未传生效时间时默认立即生效");
  assert.equal(ok.value.endsAt, 2000);
  assert.equal(ok.value.published, true);

  assert.ok(!validateAnnouncementInput(null).ok);
  assert.ok(!validateAnnouncementInput({ title: "" }).ok);
  assert.ok(!validateAnnouncementInput({ title: "x".repeat(81) }).ok);
  assert.ok(!validateAnnouncementInput({ title: "a", body: "x".repeat(2001) }).ok);
  assert.ok(!validateAnnouncementInput({ title: "a", severity: "critical" }).ok);
  // 结束时间必须晚于生效时间，否则公告永远不会展示
  assert.ok(!validateAnnouncementInput({ title: "a", startsAt: 2000, endsAt: 2000 }).ok);
  // 毫秒时间戳写成秒会被挡下
  assert.ok(!validateAnnouncementInput({ title: "a", startsAt: Date.now() }).ok);
});

test("getStatusPageData: 只返回公开目标，且不泄露主机与故障详情", () => {
  const now = Math.floor(Date.now() / 1000);

  db.insert(schema.targets)
    .values([
      {
        name: "内部命名-01",
        host: "secret.internal.example.com",
        port: 8443,
        publicEnabled: true,
        publicName: "亚太节点",
        createdAt: now,
      },
      { name: "不公开目标", host: "hidden.example.com", createdAt: now },
      {
        name: "已停用目标",
        host: "disabled.example.com",
        publicEnabled: true,
        enabled: false,
        createdAt: now,
      },
    ])
    .run();

  db.insert(schema.probeResults)
    .values([
      { targetId: 1, ts: now - 60, method: "tcp", ok: true, latencyMs: 12 },
      {
        targetId: 1,
        ts: now - 120,
        method: "tcp",
        ok: false,
        error: "ETIMEDOUT secret.internal.example.com:8443",
      },
    ])
    .run();

  db.insert(schema.incidents)
    .values({
      targetId: 1,
      kind: "down",
      startedAt: now - 300,
      summary: "连接 secret.internal.example.com:8443 失败",
    })
    .run();

  db.insert(schema.announcements)
    .values([
      {
        title: "已发布公告",
        body: "对外说明",
        severity: "incident",
        startsAt: now - 10,
        published: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        title: "草稿公告",
        body: "",
        severity: "info",
        startsAt: now - 10,
        published: false,
        createdAt: now,
        updatedAt: now,
      },
    ])
    .run();

  const data = statusPage.getStatusPageData(now);

  assert.equal(data.windowDays, statusPage.STATUS_PAGE_DAYS);
  assert.equal(data.entries.length, 1, "只展示显式公开且启用的目标");
  assert.equal(data.entries[0].name, "亚太节点", "public_name 覆盖内部命名");
  assert.equal(data.entries[0].days.length, statusPage.STATUS_PAGE_DAYS);
  assert.equal(data.entries[0].openSince, now - 300);
  assert.equal(data.announcements.length, 1, "草稿公告不对外展示");
  assert.equal(data.announcements[0].title, "已发布公告");

  // 整份公开载荷里不能出现主机名、内部命名或探测错误原文
  const payload = JSON.stringify(data);
  for (const leaked of [
    "secret.internal.example.com",
    "hidden.example.com",
    "disabled.example.com",
    "内部命名-01",
    "ETIMEDOUT",
    "summary",
  ]) {
    assert.ok(!payload.includes(leaked), `公开状态页泄露了 ${leaked}`);
  }
  // 端口不作为字段出现（时间戳里可能恰好含有相同数字，因此按键名而不是数字判断）
  assert.ok(!Object.keys(data.entries[0]).includes("port"));
});
