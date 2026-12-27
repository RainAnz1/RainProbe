import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { validateTargetInput } from "@/lib/validate";

const dir = mkdtempSync(path.join(tmpdir(), "rainprobe-batch-"));
process.env.DATABASE_TYPE = "sqlite";
process.env.DATA_DIR = dir;
process.env.AUTH_ENABLED = "true";
process.env.ADMIN_TOKEN = "batch-test-token";

after(async () => {
  const { sqlite } = await import("@/lib/db");
  sqlite?.close();
  rmSync(dir, { recursive: true, force: true });
});

function targetRequest(suffix: string, body?: unknown) {
  return new Request(`http://localhost/api/targets${suffix}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: "Bearer batch-test-token", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function batch(body: unknown) {
  const { POST } = await import("@/app/api/targets/batch/route");
  return POST(targetRequest("/batch", body));
}

async function resetTestTargets() {
  const { db, schema, sqlite } = await import("@/lib/db");
  assert.ok(sqlite && path.dirname(sqlite.name) === dir);
  await db.delete(schema.targets);
  await db.delete(schema.tags);
  return { db, schema, sqlite };
}

async function seedTargets() {
  const { db, schema } = await resetTestTargets();
  await db.insert(schema.targets).values([1, 2, 3].map((id) => ({
    id, name: `server-${id}`, host: `srv${id}.example.com`, createdAt: 1_699_999_900,
  })));
  return { db, schema };
}

test("batch: validateTargetInput 接受 setTags 相关字段", () => {
  // 验证 tagIds 正常通过
  const r = validateTargetInput({
    name: "batch-target",
    host: "example.com",
    port: 443,
    tagIds: [1, 2],
  });
  assert.ok(r.ok);
  assert.deepEqual(r.value.tagIds, [1, 2]);
  assert.equal(r.value.name, "batch-target");
});

test("batch: 停用仅关闭选中目标的进行中事件，不发送恢复通知", async (t) => {
  const { db, schema } = await seedTargets();
  const now = 1_700_000_000;
  t.mock.method(Date, "now", () => now * 1000);
  await db.insert(schema.incidents).values([
    { targetId: 1, kind: "down", summary: "旧故障", startedAt: now - 80, resolvedAt: now - 60 },
    { targetId: 1, kind: "down", summary: "连接异常", startedAt: now - 30 },
    { targetId: 1, kind: "ssl", summary: "证书临期", startedAt: now - 20 },
    { targetId: 2, kind: "gfw", summary: "疑似被墙", startedAt: now - 20 },
    { targetId: 3, kind: "down", summary: "未选中", startedAt: now - 10 },
  ]);

  const response = await batch({ action: "disable", ids: [1, "2", 2, 999] });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, affected: 2 });
  const targets = await db.select().from(schema.targets).orderBy(schema.targets.id);
  assert.deepEqual(targets.map((target) => target.enabled), [false, false, true]);
  const incidents = await db.select().from(schema.incidents).orderBy(schema.incidents.id);
  assert.deepEqual(incidents.map((incident) => incident.resolvedAt), [now - 60, now, now, now, null]);
  assert.deepEqual(await db.select().from(schema.alertsLog), []);
  assert.deepEqual(await db.select().from(schema.notificationOutbox), []);
});

test("batch: 非法 ID 整批拒绝，不删除目标或误清空标签", async () => {
  const { db, schema } = await seedTargets();
  await db.insert(schema.tags).values({ id: 1, name: "原标签", createdAt: 1 });
  await db.insert(schema.targetTags).values({ targetId: 1, tagId: 1 });
  for (const bad of [true, null, [1], {}, 0, -1, 1.5, 2 ** 53, "", "1.0", "1e0", "0x1"]) {
    assert.equal((await batch({ action: "delete", ids: [2, bad] })).status, 400);
    assert.equal((await batch({ action: "setTags", ids: [1], tagIds: [bad] })).status, 400);
  }
  assert.equal((await batch({ action: "delete", ids: [] })).status, 400);
  assert.equal((await batch({ action: "delete", ids: Array(201).fill(1) })).status, 400);
  assert.equal((await batch({ action: "setTags", ids: [1] })).status, 400);
  assert.equal((await batch({ action: "setTags", ids: [1], tagIds: Array(21).fill(1) })).status, 400);
  assert.equal((await db.select().from(schema.targets)).length, 3);
  assert.deepEqual(await db.select().from(schema.targetTags), [{ targetId: 1, tagId: 1 }]);
});

test("删除单个目标也只接受正整数 ID，不能误删科学计数法或十六进制指向的目标", async () => {
  const { db, schema } = await seedTargets();
  const { DELETE } = await import("@/app/api/targets/[id]/route");
  for (const id of ["0x1", "1e0", "1.0", "-1", "0"]) {
    const response = await DELETE(new Request(`http://localhost/api/targets/${id}`, {
      method: "DELETE", headers: { Authorization: "Bearer batch-test-token" },
    }), { params: Promise.resolve({ id }) });
    assert.equal(response.status, 400);
  }
  assert.equal((await db.select().from(schema.targets)).length, 3);
});

test("批量操作按勾选时的版本整体核对，过期、已删除或非法选择不会影响其余目标", async () => {
  const { db, schema } = await seedTargets();
  await db.insert(schema.incidents).values({ targetId: 1, kind: "down", summary: "timeout", startedAt: 1 });
  await db.insert(schema.tags).values({ id: 1, name: "生产", createdAt: 1 });
  await db.insert(schema.targetTags).values({ targetId: 1, tagId: 1 });
  await batch({ action: "disable", ids: [2] });
  const rows = () => db.select().from(schema.targets).orderBy(schema.targets.id);
  const before = await rows();
  assert.deepEqual(before.map((r) => r.settingsRevision), [0, 1, 0]);
  const invalid = { action: "delete", ids: [1, 2] };
  for (const settingsRevisions of [null, [0], [0, -1], [0, true], ["0", 1], [0, 1, 0]]) {
    assert.equal((await batch({ ...invalid, settingsRevisions })).status, 400);
  }
  assert.equal((await batch({ ...invalid, ids: [1, 1], settingsRevisions: [0, 0] })).status, 400);
  for (const action of ["delete", "setTags", "disable", "enable"]) {
    const request = { action, ids: [1, 2], settingsRevisions: [0, 0], tagIds: [] };
    assert.equal((await batch(request)).status, 409);
    assert.equal((await batch({ ...request, ids: [1, 99] })).status, 409);
    assert.deepEqual(await rows(), before);
    assert.equal((await db.select().from(schema.incidents))[0].resolvedAt, null);
    assert.deepEqual(await db.select().from(schema.targetTags), [{ targetId: 1, tagId: 1 }]);
  }
  const enabled = await batch({ action: "enable", ids: [2, 1], settingsRevisions: [1, 0] });
  assert.deepEqual(await enabled.json(), { ok: true, affected: 1 });
  const removed = await batch({ action: "delete", ids: [2, 1], settingsRevisions: [2, 0] });
  assert.deepEqual(await removed.json(), { ok: true, affected: 2 });
  assert.deepEqual((await rows()).map((row) => row.id), [3]);
});

test("新增、编辑和批量覆盖时校验所选标签原名，改名或删除后不写入旧选择", async () => {
  const { db, schema } = await seedTargets();
  const { POST } = await import("@/app/api/targets/route");
  const { PATCH } = await import("@/app/api/targets/[id]/route");
  const { changeTag } = await import("@/lib/tags");
  await db.insert(schema.tags).values([
    { id: 11, name: "甲", createdAt: 1 },
    { id: 22, name: "乙", createdAt: 1 },
  ]);
  const targets = () => db.select().from(schema.targets).orderBy(schema.targets.id);
  const before = await targets();
  const input = { name: "旧草稿", host: "service.example.test", tagIds: [22, 11], expectedTagNames: ["乙", "甲"] };
  const bulk = { action: "setTags", ids: [1, 2], settingsRevisions: [0, 0], tagIds: input.tagIds };
  for (const expectedTagNames of [null, ["乙"], ["乙", 1], ["乙", "甲", "丙"]]) {
    assert.equal((await batch({ ...bulk, expectedTagNames })).status, 400);
    assert.equal((await POST(targetRequest("", { ...input, expectedTagNames }))).status, 400);
  }
  assert.equal((await batch({ ...bulk, tagIds: [11, 11], expectedTagNames: ["甲"] })).status, 400);
  const edit = (settingsRevision: number) => PATCH(new Request("http://localhost/api/targets/1", {
    method: "PATCH", headers: { Authorization: "Bearer batch-test-token", "Content-Type": "application/json" },
    body: JSON.stringify({ ...input, settingsRevision }),
  }), { params: Promise.resolve({ id: "1" }) });
  // 所选标签尚未关联到目标，改名不会更新这些目标的设置版本。
  assert.equal(await changeTag(22, "丙"), 0);
  for (const response of [
    await POST(targetRequest("", input)), await edit(0),
    await batch({ ...bulk, expectedTagNames: input.expectedTagNames }),
  ]) {
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "STALE_TAG");
  }
  assert.deepEqual(await targets(), before);
  assert.deepEqual(await db.select().from(schema.targetTags), []);
  assert.equal((await batch({ ...bulk, expectedTagNames: ["丙", "甲"] })).status, 200);
  assert.deepEqual((await targets()).map((r) => r.groupName), ["丙", "丙", ""]);
  assert.equal(await changeTag(22, null), 2);
  assert.equal((await (await edit(1)).json()).code, "STALE_TARGET");
  assert.equal((await (await edit(2)).json()).code, "STALE_TAG");
  assert.deepEqual((await targets()).map((r) => r.groupName), ["甲", "甲", ""]);
});

test("batch: 先核实全部目标和标签，按请求顺序去重覆盖，显式空数组才清空", async () => {
  const { db, schema } = await seedTargets();
  await db.insert(schema.tags).values([10, 20, 30].map((id) => ({ id, name: `标签${id}`, createdAt: 1 })));
  const links = () => db.select().from(schema.targetTags)
    .orderBy(schema.targetTags.targetId, schema.targetTags.tagId);
  const original = [1, 2, 3].map((targetId) => ({ targetId, tagId: 10 }));
  await db.insert(schema.targetTags).values(original);
  assert.equal((await batch({ action: "setTags", ids: [1, 999], tagIds: [20] })).status, 404);
  assert.equal((await batch({ action: "setTags", ids: [1, 2], tagIds: [20, 999] })).status, 404);
  assert.deepEqual(await links(), original);

  const replaced = await batch({ action: "setTags", ids: ["1", 1, 2], tagIds: ["30", 20, 30] });
  assert.deepEqual(await replaced.json(), { ok: true, affected: 2 });
  assert.deepEqual(await links(), [
    { targetId: 1, tagId: 20 }, { targetId: 1, tagId: 30 },
    { targetId: 2, tagId: 20 }, { targetId: 2, tagId: 30 },
    { targetId: 3, tagId: 10 },
  ]);
  assert.equal((await batch({ action: "setTags", ids: [1], tagIds: [] })).status, 200);
  const targets = await db.select().from(schema.targets).orderBy(schema.targets.id);
  assert.equal(targets[0].tagId, null);
  assert.equal(targets[0].groupName, "");
  assert.equal(targets[1].tagId, 30);
  assert.equal(targets[1].groupName, "标签30");
  assert.deepEqual(await links(), [
    { targetId: 2, tagId: 20 }, { targetId: 2, tagId: 30 }, { targetId: 3, tagId: 10 },
  ]);
  const deleted = await batch({ action: "delete", ids: [2, "2"] });
  assert.deepEqual(await deleted.json(), { ok: true, affected: 1 });
  assert.deepEqual(await links(), [{ targetId: 3, tagId: 10 }]);
});

async function importTargets(body: unknown) {
  const { POST } = await import("@/app/api/targets/import/route");
  return POST(targetRequest("/import", body));
}

async function exportTargets() {
  const { GET } = await import("@/app/api/targets/export/route");
  const response = await GET(targetRequest("/export"));
  assert.equal(response.status, 200);
  return await response.json() as { version: number; targets: Record<string, unknown>[] };
}

test("导入与导出按名称去重，保留主标签顺序，不沿用其他实例的标签 ID", async () => {
  const { db, schema } = await resetTestTargets();
  await db.insert(schema.tags).values([
    { id: 1, name: "本地同号标签", createdAt: 1 },
    { id: 2, name: "已有标签", createdAt: 1 },
  ]);
  const input = [
    {
      name: "网站", host: "site.example.invalid", port: 9443, checkMethod: "http",
      httpScheme: "https", httpPath: "/health", httpMethod: "HEAD", sslMonitor: true,
      retries: 2, recoveryThreshold: 3, alertsEnabled: false,
      tags: [" 新主标签 ", "已有标签", "新主标签"], tagId: 1, tagIds: [1],
    },
    { name: "无标签", host: "host.example.invalid", tagId: 1, tagIds: [1], enabled: false },
  ];
  const response = await importTargets(input);
  assert.equal(response.status, 201);
  const targets = await db.select().from(schema.targets).orderBy(schema.targets.id);
  assert.equal(targets.length, 2);
  assert.deepEqual(await response.json(), {
    ok: true, created: 2, failed: 0, results: targets.map(({ id }, index) => ({ index, id })),
  });
  const tags = await db.select().from(schema.tags).orderBy(schema.tags.id);
  assert.deepEqual(tags.map((t) => t.name), ["本地同号标签", "已有标签", "新主标签"]);
  assert.equal(targets[0].tagId, tags[2].id);
  assert.equal(targets[0].groupName, "新主标签");
  assert.equal(targets[1].tagId, null);
  assert.equal(targets[1].groupName, "");
  const file = await exportTargets();
  assert.equal(file.version, 1);
  assert.deepEqual(file.targets.map((t) => t.tags), [["新主标签", "已有标签"], []]);
  assert.equal(file.targets[0].httpPath, "/health");
  assert.equal(file.targets[0].alertsEnabled, false);
  assert.equal(file.targets[1].enabled, false);
  for (const target of file.targets) {
    assert.ok(!("tagIds" in target) && !("tagId" in target) && !("id" in target));
  }

  await resetTestTargets();
  assert.equal((await importTargets(file)).status, 201);
  assert.deepEqual((await exportTargets()).targets, file.targets);
});

test("导入拒绝未知版本，非法目标或标签不留下新目标和孤立标签", async () => {
  const { db, schema } = await resetTestTargets();
  const target = { name: "网站", host: "site.example.invalid", tags: ["不可残留"] };
  assert.equal((await importTargets({ version: 2, targets: [target] })).status, 400);
  const invalid = [
    null, { ...target, port: 0 }, { ...target, tags: "生产" }, { ...target, tags: ["生产", 1] },
    { ...target, tags: ["生产", " "] }, { ...target, tags: ["A\nB"] }, { ...target, tags: ["X".repeat(33)] },
    { ...target, tags: Array.from({ length: 21 }, (_, i) => `标签${i}`) },
  ];
  const response = await importTargets({ targets: invalid });
  assert.equal(response.status, 207);
  const report = await response.json();
  assert.equal(report.created, 0);
  assert.equal(report.failed, invalid.length);
  for (const index of invalid.keys()) {
    assert.equal(report.results[index].index, index);
    assert.match(report.results[index].error, /目标|端口|标签|tags/);
  }
  assert.deepEqual(await db.select().from(schema.targets), []);
  assert.deepEqual(await db.select().from(schema.tags), []);
});

test("导入关联写入失败时仅回滚该项，继续处理后续目标，响应不泄露原始错误", async (t) => {
  const { db, schema, sqlite } = await resetTestTargets();
  sqlite.exec(`
    CREATE TEMP TRIGGER reject_import_link BEFORE INSERT ON main.target_tags
    WHEN (SELECT name FROM tags WHERE id = NEW.tag_id) = '故障标签'
    BEGIN
      SELECT RAISE(ABORT, 'private-trigger-detail');
    END;
  `);
  t.after(() => { sqlite.exec("DROP TRIGGER IF EXISTS temp.reject_import_link"); });
  const response = await importTargets({ version: 1, targets: [
    { name: "应回滚", host: "private.example.invalid", httpPath: "/secret-path", tags: ["不可残留", "故障标签"] },
    { name: "可保存", host: "ok.example.invalid", tags: ["保留"] },
  ] });
  assert.equal(response.status, 207);
  const text = await response.text();
  assert.doesNotMatch(text, /private-trigger-detail|example\.invalid|secret-path|target_tags|INSERT INTO|故障标签/i);
  const report = JSON.parse(text);
  assert.equal(report.created, 1);
  assert.equal(report.failed, 1);
  assert.equal(report.results[0].index, 0);
  assert.match(report.results[0].error, /失败/);
  const targets = await db.select().from(schema.targets);
  const tags = await db.select().from(schema.tags);
  assert.deepEqual(targets.map((target) => target.name), ["可保存"]);
  assert.deepEqual(tags.map((tag) => tag.name), ["保留"]);
  assert.deepEqual(report.results[1], { index: 1, id: targets[0].id });
  assert.deepEqual(await db.select().from(schema.targetTags), [{ targetId: targets[0].id, tagId: tags[0].id }]);
});

test("普通新增拒绝丢失或布尔类型的标签 ID，失败不创建目标", async () => {
  const { db, schema } = await resetTestTargets();
  const { POST } = await import("@/app/api/targets/route");
  await db.insert(schema.tags).values({ id: 1, name: "本地标签", createdAt: 1 });
  const create = (tags: object) => POST(targetRequest("", { name: "目标", host: "site.example.invalid", ...tags }));
  assert.equal((await create({ tagIds: [1, 999] })).status, 409);
  assert.equal((await create({ tagId: true })).status, 400);
  assert.equal((await create({ tagIds: [true] })).status, 400);
  assert.deepEqual(await db.select().from(schema.targets), []);
  assert.deepEqual(await db.select().from(schema.targetTags), []);
  const saved = await create({ tagIds: ["1", 1] });
  assert.equal(saved.status, 201);
  const { id } = await saved.json();
  assert.deepEqual(await db.select().from(schema.targetTags), [{ targetId: id, tagId: 1 }]);
});
