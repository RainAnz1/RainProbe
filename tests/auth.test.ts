import assert from "node:assert/strict";
import { afterEach, before, beforeEach, test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loginDestination } from "@/lib/login-destination";

process.env.DATABASE_TYPE = "sqlite";
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "server-ssl-auth-"));

type AuthModule = typeof import("@/lib/auth");
type AuditModule = typeof import("@/lib/security-audit");
type DbModule = typeof import("@/lib/db");

let auth: AuthModule;
let audit: AuditModule;
let db: DbModule["db"];
let schema: DbModule["schema"];

test("登录后保留单个事件编号和已知目标锚点，丢弃其他跳转参数", () => {
  assert.equal(loginDestination("/incidents?id=42"), "/incidents?id=42");
  assert.equal(loginDestination("/incidents?id=%2342&other=discard"), "/incidents?id=42");
  for (const input of ["id=0", "id=1&id=2", "id=-1", "id=1e2", "id=99999999999999999999", "id=abc"]) {
    assert.equal(loginDestination("/incidents?" + input), "/incidents");
  }
  for (const section of ["#quality", "#reachability", "#certificate"]) {
    assert.equal(loginDestination("/targets/7", section), "/targets/7" + section);
    assert.equal(loginDestination("/targets/7/edit", section), "/targets/7/edit");
  }
  assert.equal(loginDestination("/targets/7", "#other"), "/targets/7");
  for (const input of [null, "//example.test", "https://example.test", "/alerts?next=/tags", "/api/auth/session"]) {
    assert.equal(loginDestination(input), "/");
  }
});

before(async () => {
  const dbModule = await import("@/lib/db");
  db = dbModule.db;
  schema = dbModule.schema;
  audit = await import("@/lib/security-audit");
  auth = await import("@/lib/auth");
});

beforeEach(() => {
  // 仓库默认不启用登录，鉴权行为用例需要显式打开总开关。
  process.env.AUTH_ENABLED = "true";
});

afterEach(async () => {
  delete process.env.AUTH_ENABLED;
  delete process.env.ADMIN_TOKEN;
  delete process.env.ADMIN_TOKEN_PREVIOUS;
  delete process.env.ADMIN_SESSION_DAYS;
  delete process.env.ALLOW_UNAUTHENTICATED_MUTATIONS;
  delete process.env.LOGIN_RATE_LIMIT_MAX;
  delete process.env.LOGIN_RATE_LIMIT_WINDOW_SECONDS;
  await db.delete(schema.securityAuditLog);
});

function request(ip = "203.0.113.10", init?: RequestInit): Request {
  const headers = new Headers(init?.headers);
  headers.set("x-forwarded-for", `198.51.100.2, ${ip}`);
  return new Request("http://localhost/api/targets", { ...init, headers });
}

test("未启用鉴权时所有访问者都是管理员，且不写越权审计", async () => {
  delete process.env.AUTH_ENABLED;
  process.env.ADMIN_TOKEN = "token-should-be-ignored";

  const state = auth.getAuthState(request());
  assert.equal(state.mode, "disabled");
  assert.equal(state.role, "admin");
  assert.equal(state.authenticated, false);
  // 不对外暴露服务端是否已经配置了 ADMIN_TOKEN
  assert.equal(state.adminTokenConfigured, false);
  assert.equal(await auth.isAuthorizedMutation(request()), true);
  assert.equal((await db.select().from(schema.securityAuditLog)).length, 0);
});

test("未启用鉴权时登录接口拒绝签发会话", async () => {
  delete process.env.AUTH_ENABLED;
  process.env.ADMIN_TOKEN = "route-secret-token";
  const { POST } = await import("@/app/api/auth/login/route");
  const response = await POST(
    new Request("https://localhost/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.72" },
      body: JSON.stringify({ token: "route-secret-token" }),
    }),
  );
  assert.equal(response.status, 409);
  assert.equal(response.headers.get("set-cookie"), null);
});

test("启用鉴权后未配置管理员令牌时管理操作默认拒绝，旧兼容开关也不能公开后台", async () => {
  assert.equal(auth.getAuthState(request()).mode, "read_only");
  assert.equal(await auth.isAuthorizedMutation(request()), false);
  assert.equal((await db.select().from(schema.securityAuditLog)).length, 1);

  process.env.ALLOW_UNAUTHENTICATED_MUTATIONS = "true";
  assert.equal(auth.getAuthState(request()).mode, "read_only");
  assert.equal(await auth.isAuthorizedMutation(request()), false);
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

test("登录失败按代理传入的真实来源 IP 持久化限流", async () => {
  process.env.LOGIN_RATE_LIMIT_MAX = "3";
  process.env.LOGIN_RATE_LIMIT_WINDOW_SECONDS = "60";
  const req = request("203.0.113.55");
  assert.equal(audit.getClientIp(req), "203.0.113.55");

  for (let attempt = 0; attempt < 3; attempt += 1) {
    await audit.recordSecurityAudit(req, "login_failure", false, undefined, 1_000 + attempt);
  }
  const blocked = await audit.getLoginRateLimit(req, 1_010);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.attempts, 3);
  assert.equal(blocked.retryAfterSeconds, 50);
  assert.equal((await audit.getLoginRateLimit(req, 1_061)).allowed, true);
});

test("被限流和越权事件按 IP 与路径合并，避免审计写入风暴", async () => {
  const req = request("203.0.113.90");
  await audit.recordSecurityAudit(req, "authorization_denied", false, undefined, 1_000);
  await audit.recordSecurityAudit(req, "authorization_denied", false, undefined, 1_030);
  await audit.recordSecurityAudit(req, "authorization_denied", false, undefined, 1_061);
  assert.equal((await db.select().from(schema.securityAuditLog)).length, 2);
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
  for (const remainingAttempts of [1, 0]) {
    const failed = await POST(wrong());
    assert.equal(failed.status, 401);
    assert.deepEqual(await failed.json(), { error: "账号或密码错误", remainingAttempts });
  }
  const blocked = await POST(wrong());
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("Retry-After")) > 0);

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

test("浏览器账号密码签发管理员会话，错误账号计入登录失败", async () => {
  process.env.ADMIN_TOKEN = "scoped-password";
  process.env.ADMIN_USERNAME = "operator";
  const { POST } = await import("@/app/api/auth/login/route");
  const login = (username: string) => request("203.0.113.23", {
    method: "POST", body: JSON.stringify({ username, password: "scoped-password" }),
  });
  try {
    assert.equal((await POST(login("wrong-account"))).status, 401);
    const result = await POST(login("operator"));
    assert.equal(result.status, 200);
    assert.match(result.headers.get("set-cookie") ?? "", /admin_session=/);
  } finally {
    delete process.env.ADMIN_USERNAME;
  }
});
