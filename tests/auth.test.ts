import assert from "node:assert/strict";
import { afterEach, before, test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "server-ssl-auth-"));

type AuthModule = typeof import("@/lib/auth");
type AuditModule = typeof import("@/lib/security-audit");
type DbModule = typeof import("@/lib/db");

let auth: AuthModule;
let audit: AuditModule;
let db: DbModule["db"];
let schema: DbModule["schema"];

before(async () => {
  const dbModule = await import("@/lib/db");
  db = dbModule.db;
  schema = dbModule.schema;
  audit = await import("@/lib/security-audit");
  auth = await import("@/lib/auth");
});

afterEach(() => {
  delete process.env.ADMIN_TOKEN;
  delete process.env.ADMIN_TOKEN_PREVIOUS;
  delete process.env.ADMIN_SESSION_DAYS;
  delete process.env.ALLOW_UNAUTHENTICATED_MUTATIONS;
  delete process.env.LOGIN_RATE_LIMIT_MAX;
  delete process.env.LOGIN_RATE_LIMIT_WINDOW_SECONDS;
  db.delete(schema.securityAuditLog).run();
});

function request(ip = "203.0.113.10", init?: RequestInit): Request {
  const headers = new Headers(init?.headers);
  headers.set("x-forwarded-for", `198.51.100.2, ${ip}`);
  return new Request("http://localhost/api/targets", { ...init, headers });
}

test("未配置管理员令牌时管理操作默认拒绝，仅显式兼容开关可放行", () => {
  assert.equal(auth.getAuthState(request()).mode, "read_only");
  assert.equal(auth.isAuthorizedMutation(request()), false);
  assert.equal(db.select().from(schema.securityAuditLog).all().length, 1);

  process.env.ALLOW_UNAUTHENTICATED_MUTATIONS = "true";
  assert.equal(auth.getAuthState(request()).mode, "insecure_compat");
  assert.equal(auth.isAuthorizedMutation(request()), true);
});

test("签名会话不包含原始令牌，并随当前或旧令牌轮换失效", () => {
  process.env.ADMIN_TOKEN = "new-secret-token";
  process.env.ADMIN_TOKEN_PREVIOUS = "old-secret-token";
  process.env.ADMIN_SESSION_DAYS = "7";

  const current = auth.createAdminSession("new-secret-token", 1_000);
  const previous = auth.createAdminSession("old-secret-token", 1_000);
  assert.ok(current);
  assert.ok(previous);
  assert.equal(current.value.includes("new-secret-token"), false);
  assert.equal(current.expiresAt, 1_000 + 7 * 86_400);
  assert.equal(previous.usedPreviousToken, true);
  assert.equal(auth.verifyAdminSession(previous.value, 1_001), true);

  delete process.env.ADMIN_TOKEN_PREVIOUS;
  assert.equal(auth.verifyAdminSession(previous.value, 1_001), false);
  assert.equal(auth.verifyAdminSession(current.value, 1_001), true);
  assert.equal(auth.verifyAdminSession(current.value, current.expiresAt), false);
  const legacyCookieRequest = request("203.0.113.56", {
    headers: { cookie: `${auth.LEGACY_ADMIN_COOKIE}=new-secret-token` },
  });
  assert.equal(auth.getAuthState(legacyCookieRequest).role, "viewer");
});

test("登录失败按代理传入的真实来源 IP 持久化限流", () => {
  process.env.LOGIN_RATE_LIMIT_MAX = "3";
  process.env.LOGIN_RATE_LIMIT_WINDOW_SECONDS = "60";
  const req = request("203.0.113.55");
  assert.equal(audit.getClientIp(req), "203.0.113.55");

  for (let attempt = 0; attempt < 3; attempt += 1) {
    audit.recordSecurityAudit(req, "login_failure", false, undefined, 1_000 + attempt);
  }
  const blocked = audit.getLoginRateLimit(req, 1_010);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.attempts, 3);
  assert.equal(blocked.retryAfterSeconds, 50);
  assert.equal(audit.getLoginRateLimit(req, 1_061).allowed, true);
});

test("被限流和越权事件按 IP 与路径合并，避免审计写入风暴", () => {
  const req = request("203.0.113.90");
  audit.recordSecurityAudit(req, "authorization_denied", false, undefined, 1_000);
  audit.recordSecurityAudit(req, "authorization_denied", false, undefined, 1_030);
  audit.recordSecurityAudit(req, "authorization_denied", false, undefined, 1_061);
  assert.equal(db.select().from(schema.securityAuditLog).all().length, 2);
});

test("登录接口签发安全会话并在达到失败阈值后返回 429", async () => {
  process.env.ADMIN_TOKEN = "route-secret-token";
  process.env.LOGIN_RATE_LIMIT_MAX = "2";
  process.env.LOGIN_RATE_LIMIT_WINDOW_SECONDS = "900";
  const { POST } = await import("@/app/api/auth/login/route");
  const wrong = () =>
    new Request("http://localhost/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.70" },
      body: JSON.stringify({ token: "wrong" }),
    });
  assert.equal((await POST(wrong())).status, 401);
  assert.equal((await POST(wrong())).status, 401);
  assert.equal((await POST(wrong())).status, 429);

  const successRequest = new Request("https://localhost/api/auth/login", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": "203.0.113.71",
      "x-forwarded-proto": "https",
    },
    body: JSON.stringify({ token: "route-secret-token" }),
  });
  const success = await POST(successRequest);
  assert.equal(success.status, 200);
  const setCookie = success.headers.get("set-cookie") ?? "";
  assert.match(setCookie, /admin_session=/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /Secure/);
  assert.equal(setCookie.includes("route-secret-token"), false);
});
