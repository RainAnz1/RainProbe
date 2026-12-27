import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { ShowTargetDisplay } from "@/lib/show-settings";

process.env.DATABASE_TYPE = "sqlite";
const dir = mkdtempSync(path.join(tmpdir(), "rainprobe-show-test-"));
process.env.DATA_DIR = dir;

after(async () => {
  const { sqlite } = await import("@/lib/db");
  sqlite?.close();
  rmSync(dir, { recursive: true, force: true });
});

async function put(body: object, authenticated = true) {
  const { PUT } = await import("@/app/api/admin/show/route");
  return PUT(new Request("http://test/api/admin/show", {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      ...(authenticated ? { authorization: "Bearer show-test-password" } : {}),
    },
    body: JSON.stringify(body),
  }));
}

test("公开页只发布管理员指定的别名与本机历史，停用、过期与关闭即时生效", async () => {
  process.env.AUTH_ENABLED = "true";
  process.env.ADMIN_TOKEN = "show-test-password";
  const { db, schema, sqlite } = await import("@/lib/db");
  const { publicServices } = await import("@/lib/show-page");
  const now = Math.floor(Date.now() / 1000);
  const [target] = await db
    .insert(schema.targets)
    .values({ name: "内部目标名", host: "internal.example.test", createdAt: now })
    .returning();
  sqlite!
    .prepare("update targets set public_enabled=1, public_name=? where id=?")
    .run("旧版公开名", target.id);
  assert.equal(await publicServices(), null);
  assert.equal((await put({ enabled: true }, false)).status, 401);
  assert.equal((await put({ enabled: true })).status, 200);
  assert.deepEqual(await publicServices(), []);
  assert.equal((await put({ targetId: target.id, alias: "下载服务" })).status, 200);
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
  const stale = (await publicServices(now + 3600))?.[0];
  assert.equal(stale?.status, "stale");
  assert.equal(stale?.lastLatency, null);
  sqlite!.prepare("update targets set recovery_threshold=2 where id=?").run(target.id);
  await db.insert(schema.incidents).values({
    targetId: target.id, kind: "down", summary: "首次失败原因", startedAt: now - 300,
  });
  const recovering = (await publicServices(now))?.[0];
  assert.equal(recovering?.status, "recovering");
  assert.doesNotMatch(JSON.stringify(recovering), /首次失败原因|recoveryCount|recoveryThreshold|incidentId/);
  sqlite!.prepare("update targets set enabled=0 where id=?").run(target.id);
  assert.deepEqual(await publicServices(), []);
  sqlite!.prepare("update targets set enabled=1 where id=?").run(target.id);
  await put({ targetId: target.id, alias: "" });
  assert.deepEqual(await publicServices(), []);
  process.env.AUTH_ENABLED = "false";
  assert.equal(await publicServices(), null);
  assert.equal((await put({ enabled: true })).status, 409);
  assert.equal((await put({ targetId: target.id, alias: "未登录预设" })).status, 409);
  assert.equal((await put({ enabled: false })).status, 200);
  process.env.AUTH_ENABLED = "true";
  delete process.env.ADMIN_TOKEN;
  assert.equal(await publicServices(), null);
});

test("公开分组有独立顺序，显式发布控制地址与每日延迟", async () => {
  process.env.AUTH_ENABLED = "true";
  process.env.ADMIN_TOKEN = "show-test-password";
  const { db, schema, sqlite } = await import("@/lib/db");
  const { publicServices } = await import("@/lib/show-page");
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
    { targetId: first.id, ts: now, revision: first.probeRevision + 1, ok: true, latencyMs: 6666, method: "tcp" },
    { targetId: first.id, ts: now, nodeId: "show-remote", ok: true, latencyMs: 7777, method: "tcp" },
    { targetId: first.id, ts: now - 86_400, ok: true, latencyMs: 50, method: "tcp" },
    { targetId: second.id, ts: now - 120, ok: true, latencyMs: 20, method: "tcp" },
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
  assert.doesNotMatch(JSON.stringify(published), /内部|private-b|8888|7777|6666/);

  const { publicStatusView } = await import("@/components/PublicStatusGroups");
  const all = publicStatusView(published!);
  assert.equal(all.headline, "1 项服务异常");
  assert.equal(all.last, now);
  const apps = publicStatusView(published!, "应用");
  assert.equal(apps.headline, "本组服务运行正常");
  assert.equal(apps.last, now - 120);
  assert.deepEqual([...apps.groups.keys()], ["应用"]);
  assert.deepEqual(apps.visible.map((s) => [s.alias, s.uptime]), [["乙", 100]]);
  assert.deepEqual(apps.names, ["网站", "应用"]);

  assert.equal((await put({ showLatency: false, groups: [groups[0]] })).status, 200);
  const updated = (await publicServices(now))!;
  const after = updated.find(({ alias }) => alias === "甲")!;
  assert.deepEqual(publicStatusView(updated, null).visible, [after]);
  assert.deepEqual(publicStatusView(updated, "网站"), publicStatusView(updated));
  assert.equal(publicStatusView([], "网站").headline, "暂无公开服务");
  assert.equal(after.group, null);
  assert.equal(after.latencyDays, null);
  assert.equal(after.lastLatency, null);
  assert.equal(after.days[29], 20 / 21);
  assert.equal((await put({ ...firstSettings, groupId: null, published: false })).status, 200);
  assert.deepEqual((await publicServices(now))?.map(({ alias }) => alias), ["乙"]);
});

test("旧公开设置不能恢复已撤下的节点或地址，也不能覆盖其他窗口的别名和分组", async () => {
  process.env.AUTH_ENABLED = "true";
  process.env.ADMIN_TOKEN = "show-test-password";
  const { db, schema, sqlite } = await import("@/lib/db");
  assert.ok(sqlite && path.dirname(sqlite.name) === dir);
  const { readShowSettings } = await import("@/lib/show-settings");
  const [target] = await db.insert(schema.targets).values({
    name: "跨页编辑", host: "protected.example.test", createdAt: 1,
  }).returning();
  const groups = [{ id: "a", name: "公开服务" }];
  await db.delete(schema.showSettings);
  assert.equal((await put({ groups: [], expectedGroups: groups })).status, 409);
  assert.equal((await put({ groups, expectedGroups: [] })).status, 200);
  assert.equal((await put({ groups: [], expectedGroups: [] })).status, 409);
  const base = { targetId: target.id, expectedHost: target.host };
  const read = async () => (await db.select().from(schema.showTargets)).find((row) => row.targetId === target.id);
  let current: ShowTargetDisplay = { alias: "站点", published: true, showAddress: true, groupId: "a" };
  const save = (expectedDisplay: ShowTargetDisplay | null, change: ShowTargetDisplay) =>
    put({ ...base, expectedDisplay, ...change });

  assert.equal((await put({ ...base, ...current, expectedDisplay: {}, published: false })).status, 400);
  assert.equal((await put({ ...base, alias: "", expectedDisplay: null })).status, 400);
  assert.equal((await put({ ...base, ...current, expectedDisplay: null, expectedHost: "old.test" })).status, 409);
  assert.equal((await save(null, current)).status, 200);
  assert.equal((await save(null, { ...current, alias: "旧窗口" })).status, 409);
  assert.equal((await put({ ...base, ...current, expectedDisplay: current, expectedHost: "old.test" })).status, 409);

  for (const change of [{ showAddress: false }, { published: false }, { alias: "新名称" }, { groupId: null }]) {
    const next: ShowTargetDisplay = { ...current, ...change };
    assert.equal((await save(current, next)).status, 200);
    assert.equal((await save(current, { ...current, alias: "旧窗口" })).status, 409);
    assert.deepEqual(await read(), { targetId: target.id, ...next });
    current = next;
  }
  const blank = { ...current, alias: "" };
  assert.equal((await save(current, blank)).status, 200);
  assert.equal((await save(null, current)).status, 409);
  assert.equal((await save(blank, current)).status, 200);
  // 兼容旧 API 的删除。旧页即使提交完整快照，也不能重新创建这条记录。
  assert.equal((await put({ targetId: target.id, alias: "" })).status, 200);
  assert.equal((await save(current, { ...current, published: true })).status, 409);
  assert.equal(await read(), undefined);

  assert.equal((await put({ groups: [], expectedGroups: groups })).status, 200);
  assert.equal((await put({ groups, expectedGroups: groups })).status, 409);
  assert.deepEqual((await readShowSettings()).groups, []);
  assert.equal((await put({ groups, expectedGroups: null })).status, 400);
});

test("公开名单同时读取最新本机探测与连接事件，隐藏延迟时不查询耗时", async (t) => {
  process.env.AUTH_ENABLED = "true";
  process.env.ADMIN_TOKEN = "show-test-password";
  const { db, schema, sqlite } = await import("@/lib/db");
  assert.ok(sqlite && path.dirname(sqlite.name) === dir);
  const { publicServices } = await import("@/lib/show-page");
  const now = 1_800_000_000;
  await db.delete(schema.showTargets);
  await db.delete(schema.showSettings);
  await db.insert(schema.showSettings).values({ id: 1, enabled: true, showLatency: false });
  const aliases = ["A", "B", "C", "D", "E"];
  const targets = await db.insert(schema.targets).values(aliases.map((name) => ({
    name: `内部名称${name}`, host: `${name}.example.test`, probeRevision: 2, recoveryThreshold: 2, createdAt: now - 300,
  }))).returning();
  const [retry, pending, ssl, recovering, hidden] = targets;
  await db.insert(schema.showTargets).values(targets.map(({ id }, index) => ({
    targetId: id, alias: aliases[index], published: id !== hidden.id, showAddress: true,
  })));
  const sample = { ts: now, revision: 2, method: "tcp", ok: true, latencyMs: 17 };
  await db.insert(schema.probeResults).values([
    { ...sample, targetId: retry.id, ok: false, error: "内部错误" },
    { ...sample, targetId: retry.id, retryCount: 1, latencyMs: 0 },
    { ...sample, targetId: pending.id, revision: 1, ok: false },
    { ...sample, targetId: ssl.id },
    { ...sample, targetId: recovering.id, ts: now - 60 },
    { ...sample, targetId: recovering.id },
    { ...sample, targetId: hidden.id },
  ]);
  await db.insert(schema.incidents).values([
    { targetId: ssl.id, kind: "ssl", summary: "内部证书告警", startedAt: now - 120 },
    { targetId: recovering.id, kind: "down", summary: "内部连接告警", startedAt: now - 120 },
  ]);
  const prepare = t.mock.method(sqlite, "prepare");
  const services = await publicServices(now);
  assert.ok(services);
  assert.deepEqual(services.map((s) => [s.alias, s.status, s.last, s.uptime]), [
    ["A", "degraded", now, 50], ["B", "pending", null, 0],
    ["C", "up", now, 100], ["D", "recovering", now, 100],
  ]);
  assert.ok(services.every((s) => s.address === null && s.lastLatency === null && s.latencyDays === null));
  assert.doesNotMatch(JSON.stringify(services), /内部|example\.test|hasOpenDownIncident|retryCount|revision|threshold/);
  // 设置、名单各一次，其余只有各目标的日统计。
  assert.ok(prepare.mock.callCount() <= 2 + services.length);
  for (const call of prepare.mock.calls) assert.doesNotMatch(call.arguments[0], /latency_ms/i);

  await db.update(schema.showSettings).set({ showLatency: true });
  prepare.mock.resetCalls();
  const timed = await publicServices(now);
  assert.ok(timed);
  assert.deepEqual(timed.map((s) => s.lastLatency), [0, null, 17, 17]);
  assert.ok(prepare.mock.callCount() <= 2 + 2 * timed.length);
});
