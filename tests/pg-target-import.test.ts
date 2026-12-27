import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

test("PostgreSQL 丢失提交确认时停止导入，不能把可能已创建的目标列为失败项", async (t) => {
  process.env.DATABASE_TYPE = "postgres";
  process.env.DATABASE_URL = "postgres://fixture@db.invalid/rainprobe";
  process.env.AUTH_ENABLED = "true";
  process.env.ADMIN_TOKEN = "import-fixture";
  const load = createRequire(__filename);
  load("postgres");
  const driver = load.cache[load.resolve("postgres")];
  assert.ok(driver);
  const original = driver.exports;
  t.after(() => { driver.exports = original; });

  let inserts = 0;
  let commits = 0;
  const tagQueries: string[] = [];
  function unsafe(query: string) {
    if (query.includes("SELECT version FROM schema_migrations")) {
      return [15, 16, 17, 18, 19, 20].map((version) => ({ version }));
    }
    if (query.includes('from "tags"')) {
      tagQueries.push(query);
      return { values: async () => [[2, "主标签"]] };
    }
    if (!query.startsWith('insert into "targets"')) return [];
    inserts++;
    return { values: async () => [[inserts]] };
  }
  driver.exports = () => ({
    options: { parsers: {}, serializers: {} },
    async begin(run: (tx: { unsafe: typeof unsafe }) => Promise<unknown>) {
      const result = await run({ unsafe });
      if (inserts && ++commits > 1) throw new Error("connection lost after commit");
      return result;
    },
  });

  const { POST: bulk } = await import("@/app/api/targets/import/route");
  const { POST: single } = await import("@/app/api/targets/route");
  const request = (path: string, body: unknown) => new Request(`http://test/api/targets${path}`, {
    method: "POST", headers: { Authorization: "Bearer import-fixture", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const target = { name: "站点", host: "private.example.invalid" };
  const response = await bulk(request("/import", [{ ...target, tags: ["主标签"] }, target, target]));
  assert.equal(response.status, 503);
  assert.equal(inserts, 2);
  assert.match(tagQueries[0], /order by .*"id" for share/i);
  const text = await response.text();
  assert.match(text, /核对目标列表/);
  assert.doesNotMatch(text, /results|private|connection lost|failed/);
  assert.equal((await single(request("", target))).status, 503);
  assert.equal(inserts, 3);
});
