import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "rainprobe-show-test-"));

test("公开页只发布管理员指定的别名与本机历史，停用、过期与关闭即时生效", async () => {
  process.env.AUTH_ENABLED = "true";
  process.env.ADMIN_TOKEN = "show-test-password";
  const { db, schema, sqlite } = await import("@/lib/db");
  const { publicServices } = await import("@/lib/show-page");
  const { PUT } = await import("@/app/api/admin/show/route");
  const request = (body: object, authenticated = true) =>
    new Request("http://test/api/admin/show", {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        ...(authenticated ? { authorization: "Bearer show-test-password" } : {}),
      },
      body: JSON.stringify(body),
    });
  const now = Math.floor(Date.now() / 1000);
  const [target] = await db
    .insert(schema.targets)
    .values({ name: "内部目标名", host: "internal.example.test", createdAt: now })
    .returning();
  sqlite!
    .prepare("update targets set public_enabled=1, public_name=? where id=?")
    .run("旧版公开名", target.id);
  assert.equal(await publicServices(), null);
  assert.equal((await PUT(request({ enabled: true }, false))).status, 401);
  assert.equal((await PUT(request({ enabled: true }))).status, 200);
  assert.deepEqual(await publicServices(), []);
  assert.equal((await PUT(request({ targetId: target.id, alias: "下载服务" }))).status, 200);
  assert.equal((await publicServices())?.[0].status, "pending");
  await db.insert(schema.probeResults).values([
    { targetId: target.id, ts: now - 300, ok: false, method: "tcp", error: "私有错误文本" },
    { targetId: target.id, ts: now, ok: true, latencyMs: 40, method: "tcp" },
  ]);
  const published = await publicServices(now);
  assert.equal(published?.length, 1);
  assert.equal(published[0].alias, "下载服务");
  assert.equal(published[0].status, "up");
  assert.equal(published[0].uptime, 50);
  assert.equal(published[0].days.length, 30);
  assert.doesNotMatch(JSON.stringify(published), /内部目标名|internal\.example|私有错误文本|旧版公开名/);
  assert.equal((await publicServices(now + 3600))?.[0].status, "stale");
  sqlite!.prepare("update targets set enabled=0 where id=?").run(target.id);
  assert.deepEqual(await publicServices(), []);
  sqlite!.prepare("update targets set enabled=1 where id=?").run(target.id);
  await PUT(request({ targetId: target.id, alias: "" }));
  assert.deepEqual(await publicServices(), []);
  process.env.AUTH_ENABLED = "false";
  assert.equal(await publicServices(), null);
  assert.equal((await PUT(request({ enabled: true }))).status, 409);
  assert.equal((await PUT(request({ targetId: target.id, alias: "未登录预设" }))).status, 409);
  assert.equal((await PUT(request({ enabled: false }))).status, 200);
  process.env.AUTH_ENABLED = "true";
  delete process.env.ADMIN_TOKEN;
  assert.equal(await publicServices(), null);
});
