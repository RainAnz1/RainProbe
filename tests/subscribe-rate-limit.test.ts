import assert from "node:assert/strict";
import { afterEach, before, beforeEach, test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "server-ssl-sub-rate-"));

type DbModule = typeof import("@/lib/db");
type RouteModule = typeof import("@/app/api/status/subscribe/route");

let db: DbModule["db"];
let schema: DbModule["schema"];
let POST: RouteModule["POST"];

function request(email: string, ip = "203.0.113.90"): Request {
  return new Request("http://localhost/api/status/subscribe", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.2, ${ip}` },
    body: JSON.stringify({ email }),
  });
}

before(async () => {
  const dbMod = await import("@/lib/db");
  db = dbMod.db;
  schema = dbMod.schema;
  POST = (await import("@/app/api/status/subscribe/route")).POST;
});

beforeEach(() => {
  process.env.STATUS_PAGE_ENABLED = "true";
  process.env.STATUS_SUBSCRIBE_RATE_LIMIT_MAX = "3";
  process.env.STATUS_SUBSCRIBE_RATE_LIMIT_WINDOW_SECONDS = "3600";
});

afterEach(async () => {
  delete process.env.STATUS_PAGE_ENABLED;
  delete process.env.STATUS_SUBSCRIBE_RATE_LIMIT_MAX;
  delete process.env.STATUS_SUBSCRIBE_RATE_LIMIT_WINDOW_SECONDS;
  await db.delete(schema.securityAuditLog);
  await db.delete(schema.statusSubscribers);
});

test("公开订阅接口按 IP 限流，超限返回 429 且带 Retry-After", async () => {
  for (let i = 0; i < 3; i += 1) {
    const ok = await POST(request(`rate-${i}@example.com`));
    assert.ok(ok.status === 200 || ok.status === 201, `第 ${i + 1} 次应放行，实际 ${ok.status}`);
  }

  const blocked = await POST(request("rate-overflow@example.com"));
  assert.equal(blocked.status, 429, "超出上限后必须拒绝");
  assert.ok(Number(blocked.headers.get("retry-after")) > 0, "429 需给出 Retry-After");

  // 被拒的这封邮件不应留下订阅记录
  const rows = await db.select().from(schema.statusSubscribers);
  assert.equal(
    rows.some((r: { endpoint: string }) => r.endpoint === "rate-overflow@example.com"),
    false,
  );
});

test("限流按来源 IP 隔离，不影响其它访问者", async () => {
  for (let i = 0; i < 3; i += 1) {
    await POST(request(`ipa-${i}@example.com`, "203.0.113.91"));
  }
  assert.equal((await POST(request("ipa-over@example.com", "203.0.113.91"))).status, 429);

  const other = await POST(request("ipb-1@example.com", "203.0.113.92"));
  assert.ok(other.status === 200 || other.status === 201, "另一个 IP 不应被牵连");
});

test("已订阅与新订阅返回同一句提示，避免邮箱枚举", async () => {
  const first = await POST(request("enum@example.com"));
  assert.equal(first.status, 201);
  const firstBody = await first.json();

  const second = await POST(request("enum@example.com"));
  assert.equal(second.status, 200);
  const secondBody = await second.json();

  assert.equal(secondBody.message, firstBody.message, "重复订阅不得泄露该邮箱已存在");
  assert.equal(String(secondBody.message).includes("已订阅"), false);
});
