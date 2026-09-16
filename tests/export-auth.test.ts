import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "server-ssl-export-auth-"));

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
