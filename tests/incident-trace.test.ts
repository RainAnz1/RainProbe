import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";

const dir = mkdtempSync(path.join(tmpdir(), "rainprobe-trace-"));
process.env.DATABASE_TYPE = "sqlite";
process.env.DATA_DIR = dir;

after(async () => {
  const { sqlite } = await import("@/lib/db");
  sqlite?.close();
  rmSync(dir, { recursive: true, force: true });
});

test("仅未提供编号时展示列表，允许粘贴带 # 的事件号", async () => {
  const { parseIncidentId } = await import("@/lib/incident-trace");
  assert.equal(parseIncidentId(undefined), undefined);
  assert.equal(parseIncidentId("  #123 "), 123);
  assert.equal(parseIncidentId("123"), 123);
  for (const raw of ["", "#", "0", "-1", "1.0", "1e2", "9007199254740992", ["1", "2"]]) {
    assert.equal(parseIncidentId(raw), null);
  }
});

test("旧 SSL 键跨事件复用时，按投递时刻及通知编号归属，不泄露原始载荷和渠道错误", async () => {
  const { db, schema, sqlite } = await import("@/lib/db");
  assert.ok(sqlite && path.dirname(sqlite.name) === dir);
  const { getIncidentTrace } = await import("@/lib/incident-trace");
  const { listAlertDeliveries } = await import("@/lib/alerts");
  const [{ id: targetId }] = await db.insert(schema.targets)
    .values({ name: "网站", host: "private.invalid", createdAt: 1 }).returning();
  const incident = { targetId, kind: "ssl", summary: "PRIVATE 原始错误" };
  const [first, second, third] = await db.insert(schema.incidents).values([
    { ...incident, startedAt: 90, resolvedAt: 150 },
    { ...incident, startedAt: 200, resolvedAt: 200 },
    { ...incident, startedAt: 200 },
  ]).returning();
  const dedupKey = "ssl:legacy:PRIVATE";
  const notice = {
    dedupKey, targetId, kind: "ssl", action: "open", severity: "warning",
    title: "PRIVATE 标题", body: "PRIVATE 正文", payload: "PRIVATE 载荷",
  };
  await db.insert(schema.notificationOutbox).values([
    { ...notice, ts: 100, incidentId: first.id },
    { ...notice, ts: 150, incidentId: first.id, action: "resolved", dedupKey: "other" },
    { ...notice, ts: 200, incidentId: second.id },
    { ...notice, ts: 200, incidentId: third.id },
  ]);
  const failed = { dedupKey, channel: "feishu", ok: false, title: "PRIVATE 标题" };
  await db.insert(schema.alertsLog).values([
    { ...failed, ts: 99 },
    { ...failed, ts: 100, error: "飞书业务错误 19001: https://private.invalid/PRIVATE" },
    { ...failed, ts: 120, attempt: 2, ok: true },
    { ...failed, ts: 120, channel: "email", error: "Invalid login: PRIVATE@private.invalid" },
    { ...failed, ts: 200, error: "Webhook HTTP 502 PRIVATE", channel: "webhook" },
    { ...failed, ts: 210, error: "PRIVATE" },
  ]);
  const trace = await getIncidentTrace(first.id);
  assert.ok(trace);
  assert.deepEqual(trace.notifications.map((row) => [row.action, row.deliveries.length]), [["resolved", 0], ["open", 3]]);
  assert.deepEqual(trace.notifications[1].deliveries.map((row) => [row.channel, row.attempt, row.error]), [
    ["邮件", 1, "认证失败"], ["飞书", 2, null], ["飞书", 1, "飞书业务错误 19001"],
  ]);
  assert.deepEqual((await getIncidentTrace(second.id))?.notifications[0].deliveries, []);
  const newest = await getIncidentTrace(third.id);
  assert.ok(newest);
  assert.deepEqual(newest.notifications[0].deliveries.map((row) => row.ts), [210, 200]);
  assert.equal(newest.notifications[0].deliveries[1].error, "HTTP 502");
  assert.doesNotMatch(JSON.stringify([trace, newest]), /private|dedupKey|payload|https:|@/i);
  const history = await listAlertDeliveries(100);
  assert.deepEqual(history.map((row) => row.incidentId), [third.id, third.id, first.id, first.id, first.id, null]);
  assert.deepEqual(history.map((row) => row.incidentAvailable), [true, true, true, true, true, false]);
  await db.delete(schema.incidents).where(eq(schema.incidents.id, first.id));
  const afterCleanup = await listAlertDeliveries(100);
  assert.deepEqual(afterCleanup.map((row) => row.incidentAvailable), [true, true, false, false, false, false]);
  assert.equal(afterCleanup[2].incidentId, first.id);
  assert.equal(afterCleanup[2].targetId, targetId);
});

test("追踪页区分目标首次返回的 404 与通知渠道返回的 502，不传递原文", async () => {
  const { db, schema } = await import("@/lib/db");
  const { getIncidentTrace } = await import("@/lib/incident-trace");
  const [{ id: targetId }] = await db.insert(schema.targets)
    .values({ name: "API", host: "api.example.test", createdAt: 1 }).returning();
  const [{ id: incidentId }] = await db.insert(schema.incidents).values({
    targetId, kind: "down", startedAt: 10, summary: "HTTP 404（期望 200-299）PRIVATE",
  }).returning();
  const dedupKey = "trace-different-responses";
  await db.insert(schema.notificationOutbox).values({
    targetId, incidentId, dedupKey, ts: 10, kind: "down", action: "open",
    severity: "critical", title: "", body: "", payload: "{}",
  });
  await db.insert(schema.alertsLog).values({
    dedupKey, ts: 11, channel: "webhook", ok: false, error: "Webhook HTTP 502 PRIVATE",
  });
  const trace = await getIncidentTrace(incidentId);
  assert.ok(trace);
  assert.equal(trace.incident.firstHttpStatus, 404);
  assert.equal(trace.notifications[0].deliveries[0].error, "HTTP 502");
  assert.doesNotMatch(JSON.stringify(trace), /PRIVATE|summary|期望/);
});

test("先定位事件再限制通知及投递，区分无通知、记录截断和找不到事件", async () => {
  const { db, schema } = await import("@/lib/db");
  const { getIncidentTrace, TRACE_DELIVERY_LIMIT, TRACE_NOTICE_LIMIT } = await import("@/lib/incident-trace");
  const [{ id: targetId }] = await db.insert(schema.targets)
    .values({ name: "服务", host: "service.invalid", createdAt: 1 }).returning();
  const [first, second] = await db.insert(schema.incidents).values(Array.from({ length: 102 }, (_, i) => ({
    targetId, kind: "down", startedAt: i * 500 + 1, resolvedAt: i * 500 + 450, summary: "timeout",
  }))).returning();
  assert.equal(await getIncidentTrace(99999), null);
  assert.deepEqual((await getIncidentTrace(second.id))?.notifications, []);
  await db.insert(schema.notificationOutbox).values(Array.from({ length: TRACE_NOTICE_LIMIT + 1 }, (_, i) => ({
    ts: 10 + i, targetId, incidentId: first.id, dedupKey: `trace:${i}`, kind: "down",
    action: "escalate", level: 2, severity: "critical", title: "", body: "", payload: "{}",
  })));
  await db.insert(schema.alertsLog).values(Array.from({ length: TRACE_DELIVERY_LIMIT + 1 }, (_, i) => ({
    ts: 100 + i, dedupKey: `trace:${TRACE_NOTICE_LIMIT}`, channel: "webhook", attempt: i + 1, ok: false,
  })));
  const trace = await getIncidentTrace(first.id);
  assert.ok(trace?.moreNotifications && trace.moreDeliveries);
  assert.equal(trace.notifications.length, TRACE_NOTICE_LIMIT);
  assert.equal(trace.notifications[0].level, 2);
  assert.equal(trace.notifications[0].deliveries.length, TRACE_DELIVERY_LIMIT);
  assert.equal(trace.notifications[0].deliveries.at(-1)?.attempt, 2);
});
