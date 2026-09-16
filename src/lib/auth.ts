import { createHmac, timingSafeEqual } from "node:crypto";
import { recordSecurityAudit } from "@/lib/security-audit";

export const ADMIN_SESSION_COOKIE = "admin_session";
export const LEGACY_ADMIN_COOKIE = "admin_token";

export type AuthMode = "disabled" | "token" | "read_only" | "insecure_compat";
export type AuthRole = "admin" | "viewer";

export interface AuthState {
  role: AuthRole;
  mode: AuthMode;
  authenticated: boolean;
  adminTokenConfigured: boolean;
  previousTokenConfigured: boolean;
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function currentToken(): string | null {
  return process.env.ADMIN_TOKEN?.trim() || null;
}

function previousToken(): string | null {
  return currentToken() ? process.env.ADMIN_TOKEN_PREVIOUS?.trim() || null : null;
}

function insecureCompatibilityEnabled(): boolean {
  return process.env.ALLOW_UNAUTHENTICATED_MUTATIONS === "true";
}

/**
 * 鉴权总开关，默认关闭。
 *
 * 本实例面向组织内部展示，不需要登录。关闭时所有访问者都拥有管理权限，登录入口在界面隐藏，
 * 登录接口直接拒绝签发会话。登录页、签名会话、失败限流和安全审计的实现全部原样保留，
 * 只要在 `.env` 设置 `AUTH_ENABLED=true` 并配置 `ADMIN_TOKEN` 即可恢复，无需改动代码。
 */
export function authEnabled(): boolean {
  return process.env.AUTH_ENABLED === "true";
}

export function adminTokenConfigured(): boolean {
  return currentToken() !== null;
}

export function previousAdminTokenConfigured(): boolean {
  return previousToken() !== null;
}

export function verifyAdminToken(provided: string | null | undefined): boolean {
  if (!provided) return false;
  return [currentToken(), previousToken()].some(
    (token) => token !== null && safeEqual(provided, token),
  );
}

function sessionDays(): number {
  const value = Number(process.env.ADMIN_SESSION_DAYS);
  return Number.isInteger(value) && value >= 1 && value <= 30 ? value : 30;
}

function sessionSignature(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function createAdminSession(
  providedToken: string,
  now = Math.floor(Date.now() / 1000),
): { value: string; expiresAt: number; usedPreviousToken: boolean } | null {
  const entries = [
    { token: currentToken(), previous: false },
    { token: previousToken(), previous: true },
  ];
  const match = entries.find(
    (entry) => entry.token !== null && safeEqual(providedToken, entry.token),
  );
  if (!match?.token) return null;
  const expiresAt = now + sessionDays() * 86_400;
  const payload = `v1.${expiresAt}`;
  return {
    value: `${payload}.${sessionSignature(match.token, payload)}`,
    expiresAt,
    usedPreviousToken: match.previous,
  };
}

export function verifyAdminSession(
  value: string | null | undefined,
  now = Math.floor(Date.now() / 1000),
): boolean {
  if (!value) return false;
  const [version, expiresRaw, signature, ...extra] = value.split(".");
  if (version !== "v1" || extra.length > 0 || !signature) return false;
  const expiresAt = Number(expiresRaw);
  if (!Number.isInteger(expiresAt) || expiresAt <= now) return false;
  const payload = `${version}.${expiresAt}`;
  return [currentToken(), previousToken()].some(
    (token) => token !== null && safeEqual(signature, sessionSignature(token, payload)),
  );
}

export function readCookie(req: Request, name: string): string | null {
  const cookie = req.headers.get("cookie");
  if (!cookie) return null;
  for (const part of cookie.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key !== name) continue;
    const raw = rest.join("=");
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

export function getAuthState(req: Request): AuthState {
  // 鉴权关闭时不读取任何令牌配置，也不暴露服务端是否已设置 ADMIN_TOKEN。
  if (!authEnabled()) {
    return {
      role: "admin",
      mode: "disabled",
      authenticated: false,
      adminTokenConfigured: false,
      previousTokenConfigured: false,
    };
  }
  const configured = adminTokenConfigured();
  if (!configured) {
    const insecure = insecureCompatibilityEnabled();
    return {
      role: insecure ? "admin" : "viewer",
      mode: insecure ? "insecure_compat" : "read_only",
      authenticated: false,
      adminTokenConfigured: false,
      previousTokenConfigured: false,
    };
  }
  const header = req.headers.get("authorization") ?? "";
  const provided = header.startsWith("Bearer ")
    ? header.slice(7).trim()
    : req.headers.get("x-admin-token")?.trim();
  const authenticated =
    verifyAdminToken(provided) ||
    verifyAdminSession(readCookie(req, ADMIN_SESSION_COOKIE));
  return {
    role: authenticated ? "admin" : "viewer",
    mode: "token",
    authenticated,
    adminTokenConfigured: true,
    previousTokenConfigured: previousAdminTokenConfigured(),
  };
}

/**
 * 管理操作授权。`AUTH_ENABLED` 关闭时一律放行，不写越权审计。
 *
 * 启用鉴权后恢复原策略：所有管理操作默认拒绝，没有 ADMIN_TOKEN 时仅开放读取；旧部署如确需
 * 原行为，必须显式设置 ALLOW_UNAUTHENTICATED_MUTATIONS=true，并会在界面显示不安全兼容模式。
 */
export async function isAuthorizedMutation(req: Request): Promise<boolean> {
  const authorized = getAuthState(req).role === "admin";
  if (!authorized) {
    try {
      await recordSecurityAudit(req, "authorization_denied", false, { method: req.method });
    } catch (error) {
      console.error("[security] 无法记录未授权操作:", error);
    }
  }
  return authorized;
}
