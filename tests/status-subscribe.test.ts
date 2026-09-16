import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { before, test } from "node:test";
import { eq } from "drizzle-orm";

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "server-ssl-subscribe-"));

type DbModule = typeof import("@/lib/db");
type SubscriptionsModule = typeof import("@/lib/status-subscriptions");
type MaintenanceModule = typeof import("@/lib/jobs/maintenance");

let db: DbModule["db"];
let schema: DbModule["schema"];
let subs: SubscriptionsModule;
let runMaintenance: MaintenanceModule["runMaintenance"];

const DAY = 86_400;

before(async () => {
  const dbMod = await import("@/lib/db");
  db = dbMod.db;
  schema = dbMod.schema;
  subs = await import("@/lib/status-subscriptions");
  runMaintenance = (await import("@/lib/jobs/maintenance")).runMaintenance;
});

test("subscribe: 创建邮箱订阅 → 未确认状态", async () => {
  const result = await subs.subscribe("email", "test@example.com");
  assert.equal(result.status, "created");
  assert.ok(result.id > 0);

  const all = await subs.listSubscribers();
  const row = all.find((s: { endpoint: string }) => s.endpoint === "test@example.com");
  assert.ok(row);
  assert.equal(row.type, "email");
  assert.equal(row.confirmed, false);
});

test("subscribe: 重复订阅同一邮箱 → exists_pending", async () => {
  const result = await subs.subscribe("email", "test@example.com");
  assert.equal(result.status, "exists_pending");
});

test("confirmSubscriber: 用正确 token 确认", async () => {
  const rows = await db
    .select()
    .from(schema.statusSubscribers);
  const row = rows.find((s) => s.endpoint === "test@example.com");
  assert.ok(row);

  const ok = await subs.confirmSubscriber(row.verifyToken);
  assert.equal(ok, true);

  const updated = (await subs.listSubscribers()).find((s: { endpoint: string }) => s.endpoint === "test@example.com");
  assert.ok(updated);
  assert.equal(updated.confirmed, true);
});

test("subscribe: 已确认的邮箱再次订阅 → exists_confirmed", async () => {
  const result = await subs.subscribe("email", "test@example.com");
  assert.equal(result.status, "exists_confirmed");
});

test("confirmSubscriber: 错误 token → false", async () => {
  const ok = await subs.confirmSubscriber("bad-token");
  assert.equal(ok, false);
});

test("unsubscribeByToken: 退订成功", async () => {
  const rows = await db
    .select()
    .from(schema.statusSubscribers);
  const row = rows.find((s) => s.endpoint === "test@example.com");
  assert.ok(row);

  const ok = await subs.unsubscribeByToken(row.unsubscribeToken);
  assert.equal(ok, true);

  const after = (await subs.listSubscribers()).find((s: { endpoint: string }) => s.endpoint === "test@example.com");
  assert.equal(after, undefined);
});

test("unsubscribeByToken: 重复退订 → 幂等 false", async () => {
  const ok = await subs.unsubscribeByToken("nonexistent-token");
  assert.equal(ok, false);
});

test("subscribe: webhook 类型自动确认", async () => {
  const result = await subs.subscribe("webhook", "https://hook.example.com/events", "my-secret");
  assert.equal(result.status, "created");

  const row = (await subs.listSubscribers()).find((s: { endpoint: string }) => s.endpoint === "https://hook.example.com/events");
  assert.ok(row);
  assert.equal(row.type, "webhook");
  assert.equal(row.confirmed, true);
});

test("listSubscribers: 不得返回 webhook 签名密钥", async () => {
  const row = (await subs.listSubscribers()).find(
    (s: { endpoint: string }) => s.endpoint === "https://hook.example.com/events",
  );
  assert.ok(row);

  // 管理接口在 AUTH_ENABLED=false（项目默认）时对所有访问者开放，
  // 密钥一旦进入列表载荷就等同公开。
  assert.equal("webhookSecret" in row, false, "列表载荷不得包含 webhookSecret 字段");
  assert.equal(row.hasWebhookSecret, true, "应改为只回报是否配置了密钥");
  assert.equal(
    JSON.stringify(row).includes("my-secret"),
    false,
    "序列化后的载荷不得出现密钥明文",
  );
});

test("dispatchToSubscribers 仍能取到密钥签名（列表脱敏不影响发送）", async () => {
  const [stored] = await db
    .select()
    .from(schema.statusSubscribers)
    .where(eq(schema.statusSubscribers.endpoint, "https://hook.example.com/events"))
    .limit(1);
  assert.ok(stored);
  assert.equal(stored.webhookSecret, "my-secret");
});

test("deleteSubscriber: 管理员删除", async () => {
  const row = (await subs.listSubscribers()).find((s: { endpoint: string }) => s.endpoint === "https://hook.example.com/events");
  assert.ok(row);

  const ok = await subs.deleteSubscriber(row.id);
  assert.equal(ok, true);

  assert.equal(await subs.deleteSubscriber(row.id), false);
});

test("runMaintenance: 清理 7 天未确认的订阅", async () => {
  const now = Math.floor(Date.now() / 1000);

  await subs.subscribe("email", "pending-old@example.com");
  await subs.subscribe("email", "pending-new@example.com");

  await db.update(schema.statusSubscribers)
    .set({ createdAt: now - 8 * DAY })
    .where(eq(schema.statusSubscribers.endpoint, "pending-old@example.com"));

  await runMaintenance();

  const remaining = await subs.listSubscribers();
  assert.ok(
    !remaining.find((s: { endpoint: string }) => s.endpoint === "pending-old@example.com"),
    "7 天未确认的应被清理",
  );
  assert.ok(
    remaining.find((s: { endpoint: string }) => s.endpoint === "pending-new@example.com"),
    "新建的未确认订阅应保留",
  );
});
