import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const dir = mkdtempSync(path.join(tmpdir(), "rainprobe-tag-settings-"));
process.env.DATABASE_TYPE = "sqlite";
process.env.DATA_DIR = dir;
process.env.AUTH_ENABLED = "true";
process.env.ADMIN_TOKEN = "tag-test-token";

after(async () => {
  const { sqlite } = await import("@/lib/db");
  sqlite?.close();
  rmSync(dir, { recursive: true, force: true });
});

async function fixture() {
  const { sqlite } = await import("@/lib/db");
  assert.ok(sqlite && path.dirname(sqlite.name) === dir);
  sqlite.exec(`
    DELETE FROM targets;
    DELETE FROM tags;
    INSERT INTO tags (id, name, created_at) VALUES
      (1, 'Zulu', 1), (2, 'Beta', 1), (3, 'Charlie', 1), (4, 'Alpha', 1), (5, 'Unused', 1);
    INSERT INTO targets (id, name, host, tag_id, group_name, created_at, settings_revision) VALUES
      (1, '保留主标签', 'a.example.invalid', 1, 'Zulu', 1, 4),
      (2, '补选主标签', 'b.example.invalid', 2, 'Beta', 1, 1),
      (3, '唯一标签', 'c.example.invalid', 2, 'Beta', 1, 0),
      (4, '未关联', 'd.example.invalid', 3, 'Charlie', 1, 7);
    INSERT INTO target_tags (target_id, tag_id) VALUES
      (1, 1), (1, 2), (1, 4), (2, 2), (2, 3), (2, 4), (3, 2), (4, 3);
  `);
  const settings = () => sqlite.prepare("SELECT tag_id, group_name, settings_revision FROM targets ORDER BY id").raw().all();
  const links = () => sqlite.prepare("SELECT target_id, tag_id FROM target_tags ORDER BY target_id, tag_id").raw().all();
  return { sqlite, settings, links };
}

async function change(id: number, name: string | null, admin = true, expected?: object | string) {
  const { PATCH, DELETE } = await import("@/app/api/tags/[id]/route");
  const request = new Request(`http://localhost/api/tags/${id}`, {
    method: name === null ? "DELETE" : "PATCH",
    headers: { "Content-Type": "application/json", ...(admin ? { Authorization: "Bearer tag-test-token" } : {}) },
    body: typeof expected === "string" ? expected : JSON.stringify(name === null ? expected : { name, ...expected }),
  });
  const handler = name === null ? DELETE : PATCH;
  return handler(request, { params: Promise.resolve({ id: String(id) }) });
}

test("重命名不改变主标签，删除时只为丢失主标签的目标补选，每次只递增关联目标的设置版本", async () => {
  const { settings, links } = await fixture();
  const { getTargetTags } = await import("@/lib/tags");
  const original = links();
  assert.deepEqual(await (await change(2, " Aardvark ")).json(), { ok: true });
  assert.deepEqual(links(), original);
  assert.deepEqual(settings(), [[1, "Zulu", 5], [2, "Aardvark", 2], [2, "Aardvark", 1], [3, "Charlie", 7]]);
  assert.deepEqual((await getTargetTags(1)).map((tag) => tag.name), ["Aardvark", "Alpha", "Zulu"]);

  assert.deepEqual(await (await change(2, null)).json(), { ok: true, detachedTargets: 3 });
  assert.deepEqual(settings(), [[1, "Zulu", 6], [4, "Alpha", 3], [null, "", 2], [3, "Charlie", 7]]);
  assert.deepEqual(links(), [[1, 1], [1, 4], [2, 3], [2, 4], [4, 3]]);
  assert.deepEqual(await (await change(5, null)).json(), { ok: true, detachedTargets: 0 });
  assert.equal((await change(2, null)).status, 404);
});

test("未授权、名称冲突或删除中断时保留标签、关联关系和设置版本", async (t) => {
  const { sqlite, settings, links } = await fixture();
  const snapshot = () => ({
    targets: settings(), links: links(),
    tags: sqlite.prepare("SELECT id, name FROM tags ORDER BY id").all(),
  });
  const before = snapshot();
  assert.equal((await change(2, "Renamed", false)).status, 401);
  assert.equal((await change(2, null, false)).status, 401);
  assert.equal((await change(99, "Missing")).status, 404);
  assert.equal((await change(2, "Alpha")).status, 409);
  assert.deepEqual(snapshot(), before);

  sqlite.exec(`
    CREATE TEMP TRIGGER reject_tag_delete BEFORE DELETE ON main.tags
    BEGIN SELECT RAISE(ABORT, 'tag delete interrupted'); END;
  `);
  t.after(() => { sqlite.exec("DROP TRIGGER IF EXISTS temp.reject_tag_delete"); });
  await assert.rejects(change(2, null), /tag delete interrupted/);
  assert.deepEqual(snapshot(), before);
});

test("标签改名或新增关联后，旧页面不能覆盖名称或删除，冲突时主标签和设置版本一并回滚", async () => {
  const { sqlite, settings, links } = await fixture();
  const { getTagsWithCount } = await import("@/lib/tags");
  const expected = { expectedName: "Beta", expectedTargetCount: 3 };
  assert.equal((await change(2, "线上", true, expected)).status, 200);
  const current = { ...expected, expectedName: "线上" };
  const snapshot = async () => ({ tags: await getTagsWithCount(), targets: settings(), links: links() });
  async function rejectStale(guard: typeof expected) {
    const before = await snapshot();
    for (const name of [null, "误改"]) {
      const response = await change(2, name, true, guard);
      assert.equal(response.status, 409);
      const result = await response.json();
      assert.equal(result.code, "STALE_TAG");
      assert.match(result.error, name === null ? /未删除/ : /未重命名/);
      assert.deepEqual(await snapshot(), before);
    }
  }
  await rejectStale(expected);
  sqlite.exec("INSERT INTO target_tags (target_id, tag_id) VALUES (4, 2)");
  await rejectStale(current);
  const deleted = await change(2, null, true, { ...current, expectedTargetCount: 4 });
  assert.deepEqual(await deleted.json(), { ok: true, detachedTargets: 4 });
});

test("旧库标签原名按原值核对，含换行的名称仍可更正或删除", async () => {
  const { sqlite } = await fixture();
  const legacy = "旧\n名称";
  const setName = sqlite.prepare("UPDATE tags SET name = ? WHERE id = 5");
  setName.run(legacy);
  const expected = { expectedName: legacy, expectedTargetCount: 0 };
  assert.equal((await change(5, null, true, { ...expected, expectedName: legacy + " " })).status, 409);
  assert.equal((await change(5, "新\n名称", true, expected)).status, 400);
  assert.equal((await change(5, "新名称", true, expected)).status, 200);
  setName.run(legacy);
  assert.equal((await change(5, null, true, expected)).status, 200);
});

test("不完整或损坏的标签校验参数不能退回无条件操作，空标签允许传入关联数 0", async () => {
  const { settings, links } = await fixture();
  const before = [settings(), links()];
  for (const expected of [
    "{", "null", { expectedName: "Unused" }, { expectedTargetCount: 0 }, { expectedName: false, expectedTargetCount: 0 },
    ...[-1, 0.5, "0", false, null, 2 ** 53].map((expectedTargetCount) => ({ expectedName: "Unused", expectedTargetCount })),
  ]) {
    assert.equal((await change(5, null, true, expected)).status, 400);
    assert.equal((await change(5, "更名", true, expected)).status, 400);
  }
  const unused = { expectedName: "Unused", expectedTargetCount: 0 };
  assert.deepEqual(await (await change(5, "Alpha", true, unused)).json(), { error: "同名标签已存在" });
  assert.deepEqual(await (await change(5, null, true, unused)).json(), { ok: true, detachedTargets: 0 });
  assert.deepEqual([settings(), links()], before);
});
