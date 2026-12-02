import {
  ADMIN_SESSION_COOKIE,
  LEGACY_ADMIN_COOKIE,
  adminTokenConfigured,
  authEnabled,
  createAdminSession,
  getAuthState,
} from "@/lib/auth";
import {
  getLoginRateLimit,
  recordSecurityAudit,
} from "@/lib/security-audit";

export const dynamic = "force-dynamic";

function isHttps(req: Request): boolean {
  return (req.headers.get("x-forwarded-proto") ?? "http").split(",")[0].trim() === "https";
}

function cookie(name: string, value: string, maxAge: number, secure: boolean): string {
  return `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}

/** 管理令牌登录：写入签名会话，不再将原始 ADMIN_TOKEN 保存在浏览器 Cookie 中。 */
export async function POST(req: Request) {
  // 鉴权关闭时不签发会话，避免留下一个无意义但看起来有效的管理 Cookie。
  if (!authEnabled()) {
    return Response.json(
      { error: "当前实例未启用登录，所有访问者均可执行管理操作" },
      { status: 409 },
    );
  }
  if (!adminTokenConfigured()) {
    return Response.json(
      { error: "服务端未设置 ADMIN_TOKEN，请在部署环境配置管理员密码" },
      { status: 503 },
    );
  }
  const now = Math.floor(Date.now() / 1000);
  const limit = await getLoginRateLimit(req, now);
  if (!limit.allowed) {
    await recordSecurityAudit(req, "login_rate_limited", false, { attempts: limit.attempts }, now);
    return Response.json(
      { error: `登录尝试过多，请在 ${limit.retryAfterSeconds} 秒后重试`, retryAfterSeconds: limit.retryAfterSeconds },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }
  const body = (await req.json().catch(() => null)) as { token?: string; username?: string; password?: string } | null;
  const accountMatches = typeof body?.username === "string" && body.username === (process.env.ADMIN_USERNAME?.trim() || "admin");
  let token = "";
  if (typeof body?.password === "string") {
    if (accountMatches) token = body.password;
  } else if (typeof body?.token === "string") {
    token = body.token.trim();
  }
  const session = createAdminSession(token, now);
  if (!session) {
    await recordSecurityAudit(req, "login_failure", false, { remaining: Math.max(0, limit.remaining - 1) }, now);
    return Response.json(
      { error: "账号或密码错误", remainingAttempts: Math.max(0, limit.remaining - 1) },
      { status: 401 },
    );
  }
  await recordSecurityAudit(req, "login_success", true, { usedPreviousToken: session.usedPreviousToken }, now);
  const secure = isHttps(req);
  const headers = new Headers({ "Content-Type": "application/json" });
  headers.append(
    "Set-Cookie",
    cookie(ADMIN_SESSION_COOKIE, session.value, session.expiresAt - now, secure),
  );
  headers.append("Set-Cookie", cookie(LEGACY_ADMIN_COOKIE, "", 0, secure));
  return new Response(
    JSON.stringify({
      ok: true,
      role: "admin",
      expiresAt: session.expiresAt,
      usedPreviousToken: session.usedPreviousToken,
    }),
    { status: 200, headers },
  );
}

/** 清除新旧管理 Cookie，并写入退出审计。 */
export async function DELETE(req: Request) {
  const state = getAuthState(req);
  await recordSecurityAudit(req, "logout", state.role === "admin");
  const secure = isHttps(req);
  const headers = new Headers({ "Content-Type": "application/json" });
  headers.append("Set-Cookie", cookie(ADMIN_SESSION_COOKIE, "", 0, secure));
  headers.append("Set-Cookie", cookie(LEGACY_ADMIN_COOKIE, "", 0, secure));
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
}
