import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "server-ssl-export-auth-"));
process.env.DATA_DIR = dir;
process.env.DATABASE_TYPE = "sqlite";

after(async () => {
  const { sqlite } = await import("@/lib/db");
  sqlite?.close();
  rmSync(dir, { recursive: true, force: true });
});

function request(): Request {
  return new Request("http://localhost/api/targets/export", {
    headers: { "x-forwarded-for": "203.0.113.55" },
  });
}

beforeEach(() => {
  // 仓库默认 AUTH_ENABLED=false（所有访问者都是管理员），
  // 要验证鉴权行为必须显式打开总开关。
  process.env.AUTH_ENABLED = "true";
  process.env.ADMIN_TOKEN = "export-route-token";
});

afterEach(() => {
  delete process.env.AUTH_ENABLED;
  delete process.env.ADMIN_TOKEN;
});

test("GET /api/targets/export 未授权时返回 401，不泄露 host/port", async () => {
  const { GET } = await import("@/app/api/targets/export/route");
  const response = await GET(request());

  assert.equal(response.status, 401);
  assert.equal(response.headers.get("content-disposition"), null, "未授权时不应触发附件下载");

  const text = await response.text();
  assert.equal(text.includes("\"host\""), false, "401 载荷不得包含目标主机字段");
  assert.equal(text.includes("\"port\""), false, "401 载荷不得包含目标端口字段");
});

test("GET /api/targets/export 带正确令牌时放行", async () => {
  const { GET } = await import("@/app/api/targets/export/route");
  const response = await GET(
    new Request("http://localhost/api/targets/export", {
      headers: {
        "x-forwarded-for": "203.0.113.55",
        authorization: "Bearer export-route-token",
      },
    }),
  );

  assert.equal(response.status, 200);
  const body = JSON.parse(await response.text());
  assert.equal(body.version, 1);
  assert.ok(Array.isArray(body.targets));
});

test("指定范围只导出选中配置，非法范围或缺失目标不能退回全量或下载残缺文件", async () => {
  const { db, sqlite, schema } = await import("@/lib/db");
  assert.ok(sqlite && path.dirname(sqlite.name) === dir);
  const { GET } = await import("@/app/api/targets/export/route");
  const url = "http://localhost/api/targets/export?";
  const get = (query: string) => GET(new Request(url + query, { headers: { authorization: "Bearer export-route-token" } }));
  await db.insert(schema.targets).values([
    { id: 1, name: "甲", host: "a.example.test", createdAt: 1 },
    { id: 2, name: "内网", host: "private.example.test", httpHostHeader: "secret.example.test", createdAt: 1 },
    { id: 3, name: "乙", host: "b.example.test", createdAt: 1 },
  ]);
  await db.insert(schema.tags).values({ id: 1, name: "保密分组", createdAt: 1 });
  await db.insert(schema.targetTags).values({ targetId: 2, tagId: 1 });
  const response = await get("ids=3,1,3");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  assert.match(response.headers.get("content-disposition") ?? "", /attachment/);
  const text = await response.text();
  assert.doesNotMatch(text, /private|内网|secret|保密分组|[rR]evision/);
  assert.deepEqual(JSON.parse(text).targets.map((t: { name: string }) => t.name), ["甲", "乙"]);
  assert.equal((await GET(new Request(url + "ids="))).status, 401);
  for (const query of ["ids=", "ids=1,", "ids=1&ids=2", "ids=0", "ids=1.2", "ids=1e0", "ids=" + Array(501).fill(1).join(",")]) {
    const result = await get(query);
    assert.equal(result.status, 400);
    assert.equal(result.headers.get("content-disposition"), null);
  }
  const missing = await get("ids=1,999");
  assert.equal(missing.status, 409);
  assert.equal(missing.headers.get("content-disposition"), null);
  assert.doesNotMatch(await missing.text(), /example\.test/);
});
