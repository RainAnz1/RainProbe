import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";

test("PostgreSQL 迁移失败后拒绝启动和就绪检查，存活检查仍独立响应", async (t) => {
  process.env.DATABASE_TYPE = "postgres";
  process.env.DATABASE_URL = "postgres://fixture:secret@db.invalid/rainprobe";
  process.env.AUTH_ENABLED = "true";
  process.env.ADMIN_TOKEN = "readiness-test";
  // 仅替换当前测试进程中的驱动工厂。可读取旧版本，升级版本列时拒绝写入。
  const load = createRequire(__filename);
  load("postgres");
  const driver = load.cache[load.resolve("postgres")];
  assert.ok(driver);
  const original = driver.exports;
  t.after(() => { driver.exports = original; });
  const failure = new Error("ALTER TABLE denied on db.invalid");
  const queries: string[] = [];
  const outsideTransaction: string[] = [];
  async function unsafe(query: string) {
    queries.push(query);
    if (query.includes("SELECT version FROM schema_migrations")) {
      return [15, 16, 17, 18].map((version) => ({ version }));
    }
    if (query.includes("probe_revision")) throw failure;
    return [];
  }
  driver.exports = () => ({
    options: { parsers: {}, serializers: {} },
    unsafe: (query: string) => {
      outsideTransaction.push(query);
      assert.fail("迁移期间和失败后不应在事务外操作数据库");
    },
    begin: (run: (tx: { unsafe: typeof unsafe }) => Promise<void>) => run({ unsafe }),
  });
  const errors: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { errors.push(args); });

  const { dbReady } = await import("@/lib/db");
  // 模拟 Web 在迁移结束后才收到第一次请求。未被及时处理的拒绝会导致 node:test 失败。
  await setImmediate();
  assert.match(queries[0], /pg_advisory_xact_lock/);
  assert.match(queries[1], /CREATE TABLE IF NOT EXISTS schema_migrations/);
  assert.ok(errors.some((args) => args.includes(failure)));
  await assert.rejects(dbReady, { message: "PostgreSQL 迁移失败" });
  const { assertDatabaseHealthy } = await import("@/lib/health");
  const { getRuntimeSnapshot } = await import("@/lib/runtime");
  await assert.rejects(assertDatabaseHealthy(), /迁移失败/);
  await assert.rejects(getRuntimeSnapshot(), /迁移失败/);

  const { GET: ready } = await import("@/app/api/health/ready/route");
  const { GET: health } = await import("@/app/api/health/route");
  const { GET: live } = await import("@/app/api/health/live/route");
  for (const response of [await ready(), await health(new Request("http://test/api/health"))]) {
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.ok, false);
    assert.equal(body.database, "unavailable");
    assert.doesNotMatch(JSON.stringify(body), /secret|db\.invalid|ALTER TABLE|迁移失败|schemaVersion/);
  }
  const alive = await live();
  assert.equal(alive.status, 200);
  assert.equal((await alive.json()).status, "alive");

  const targets = await import("@/app/api/targets/[id]/route");
  const tags = await import("@/app/api/tags/route");
  const tag = await import("@/app/api/tags/[id]/route");
  const ctx = { params: Promise.resolve({ id: "1" }) };
  const request = (path: string, method: string) => new Request(`http://test/api/${path}`, {
    method,
    headers: { Authorization: "Bearer readiness-test", "Content-Type": "application/json" },
    body: method === "POST" || method === "PATCH" ? JSON.stringify({ name: "生产" }) : undefined,
  });
  await assert.rejects(targets.DELETE(request("targets/1", "DELETE"), ctx), /迁移失败/);
  await assert.rejects(tags.GET(request("tags", "GET")), /迁移失败/);
  await assert.rejects(tags.POST(request("tags", "POST")), /迁移失败/);
  await assert.rejects(tag.PATCH(request("tags/1", "PATCH"), ctx), /迁移失败/);
  await assert.rejects(tag.DELETE(request("tags/1", "DELETE"), ctx), /迁移失败/);
  const { listAlertDeliveries } = await import("@/lib/alerts");
  const { listSecurityAudit } = await import("@/lib/security-audit");
  const { latestNotificationId } = await import("@/lib/notify-bot");
  await assert.rejects(listAlertDeliveries(), /迁移失败/);
  await assert.rejects(listSecurityAudit(), /迁移失败/);
  await assert.rejects(latestNotificationId(), /迁移失败/);
  assert.deepEqual(outsideTransaction, []);
  assert.ok(queries.at(-1)?.includes("probe_revision"), "迁移失败后不再访问旧库");
});
