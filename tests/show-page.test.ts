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

test("公开分组有独立顺序，显式发布控制地址与每日延迟", async () => {
  process.env.AUTH_ENABLED = "true";
  process.env.ADMIN_TOKEN = "show-test-password";
  const { db, schema, sqlite } = await import("@/lib/db");
  const { publicServices } = await import("@/lib/show-page");
  const { PUT } = await import("@/app/api/admin/show/route");
  const put = (body: object, authenticated = true) => PUT(new Request("http://test/api/admin/show", {
    method: "PUT",
    headers: authenticated ? { authorization: "Bearer show-test-password" } : {},
    body: JSON.stringify(body),
  }));
  const now = Date.parse("2026-12-09T13:00:00+08:00") / 1000;
  const [first, second] = await db.insert(schema.targets).values([
    { name: "内部名称甲", host: "private-a.example.test", createdAt: now },
    { name: "内部名称乙", host: "private-b.example.test", createdAt: now },
  ]).returning();
  const groups = [{ id: "apps", name: "应用" }, { id: "sites", name: "网站" }];
  assert.equal((await put({ groups }, false)).status, 401);
  assert.equal((await put({ groups: [groups[0], { id: "duplicate", name: " 应用 " }] })).status, 400);
  assert.equal((await put({ groups, enabled: true })).status, 200);
  assert.equal((await put({ targetId: first.id, alias: "", published: true })).status, 400);
  assert.equal((await put({ targetId: first.id, alias: "甲", groupId: "missing" })).status, 400);
  const firstSettings = { targetId: first.id, alias: "甲", groupId: "sites", showAddress: true };
  assert.equal((await put({ ...firstSettings, published: false })).status, 200);
  assert.deepEqual(await publicServices(now), []);
  assert.equal((await put({ ...firstSettings, published: true })).status, 200);
  assert.equal((await put({ targetId: second.id, alias: "乙", groupId: "apps" })).status, 200);
  assert.deepEqual((await publicServices(now))?.map(({ group, address }) => [group, address]), [
    ["应用", null], ["网站", null],
  ]);

  sqlite!.prepare("INSERT INTO probe_nodes (id, name, token_hash, registered_at) VALUES (?, ?, ?, ?)")
    .run("show-remote", "远程节点", "", now);
  await db.insert(schema.probeResults).values([
    ...Array.from({ length: 20 }, (_, i) => ({ targetId: first.id, ts: now - i - 1, ok: true, latencyMs: i + 1, method: "tcp" })),
    { targetId: first.id, ts: now, ok: false, latencyMs: 9999, method: "tcp", error: "内部失败原因" },
    { targetId: first.id, ts: now + 1, ok: true, latencyMs: 8888, method: "tcp" },
    { targetId: first.id, ts: now, nodeId: "show-remote", ok: true, latencyMs: 7777, method: "tcp" },
    { targetId: first.id, ts: now - 86_400, ok: true, latencyMs: 50, method: "tcp" },
  ]);
  assert.equal((await put({ showAddresses: true, groups: [...groups].reverse() })).status, 200);
  const published = await publicServices(now);
  assert.deepEqual(published?.map(({ group, address }) => [group, address]), [
    ["网站", "private-a.example.test"], ["应用", null],
  ]);
  const site = published![0];
  assert.equal(site.status, "down");
  assert.equal(site.lastLatency, null);
  assert.equal(site.days[29], 20 / 21);
  assert.equal(site.latencyDays?.[29]?.average, 11);
  assert.equal(site.latencyDays?.[29]?.p95, 19);
  assert.deepEqual(site.latencyDays?.[29]?.hours.filter((hour) => hour !== null), [11]);
  assert.equal(site.latencyDays?.[29]?.hours[12], 11);
  assert.equal(site.latencyDays?.[28]?.hours[13], 50);
  assert.doesNotMatch(JSON.stringify(published), /内部|private-b|8888|7777/);

  assert.equal((await put({ showLatency: false, groups: [groups[0]] })).status, 200);
  const after = (await publicServices(now))!.find(({ alias }) => alias === "甲")!;
  assert.equal(after.group, null);
  assert.equal(after.latencyDays, null);
  assert.equal(after.lastLatency, null);
  assert.equal(after.days[29], 20 / 21);
  assert.equal((await put({ ...firstSettings, groupId: null, published: false })).status, 200);
  assert.deepEqual((await publicServices(now))?.map(({ alias }) => alias), ["乙"]);
});
