import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";

export type SecurityEventType =
  | "login_success"
  | "login_failure"
  | "login_rate_limited"
  | "logout"
  | "authorization_denied"
  | "status_subscribe";

export interface LoginRateLimit {
  allowed: boolean;
  attempts: number;
  remaining: number;
  retryAfterSeconds: number;
  limit: number;
  windowSeconds: number;
}

function boundedInteger(raw: string | undefined, fallback: number, min: number, max: number): number {
  const value = Number(raw);
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

export function loginRateLimitConfig() {
  return {
    limit: boundedInteger(process.env.LOGIN_RATE_LIMIT_MAX, 5, 1, 100),
    windowSeconds: boundedInteger(process.env.LOGIN_RATE_LIMIT_WINDOW_SECONDS, 900, 60, 86_400),
  };
}

export function statusSubscribeRateLimitConfig() {
  return {
    limit: boundedInteger(process.env.STATUS_SUBSCRIBE_RATE_LIMIT_MAX, 5, 1, 100),
    windowSeconds: boundedInteger(process.env.STATUS_SUBSCRIBE_RATE_LIMIT_WINDOW_SECONDS, 3600, 60, 86_400),
  };
}

function short(value: string | null, maximum: number): string | null {
  if (!value) return null;
  return value.slice(0, maximum);
}

/**
 * Web 只监听回环地址并由 Caddy 代理，因此取 X-Forwarded-For 最右侧地址。
 * 审计信息只用于限流和排障，不作为身份凭据。
 */
export function getClientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  const candidate = forwarded?.split(",").at(-1)?.trim() || req.headers.get("x-real-ip")?.trim();
  return short(candidate || "unknown", 128) ?? "unknown";
}

export async function recordSecurityAudit(
  req: Request,
  eventType: SecurityEventType,
  ok: boolean,
  details?: Record<string, unknown>,
  ts = Math.floor(Date.now() / 1000),
): Promise<void> {
  const pathname = (() => {
    try {
      return new URL(req.url).pathname;
    } catch {
      return "/unknown";
    }
  })();
  const detailText = details ? JSON.stringify(details).slice(0, 1000) : null;
  const clientIp = getClientIp(req);
  if (eventType === "login_rate_limited" || eventType === "authorization_denied") {
    const [duplicate] = await db
      .select({ id: schema.securityAuditLog.id })
      .from(schema.securityAuditLog)
      .where(
        and(
          eq(schema.securityAuditLog.eventType, eventType),
          eq(schema.securityAuditLog.clientIp, clientIp),
          eq(schema.securityAuditLog.path, pathname),
          gte(schema.securityAuditLog.ts, ts - 60),
        ),
      )
      .limit(1);
    if (duplicate) return;
  }
  await db.insert(schema.securityAuditLog)
    .values({
      ts,
      eventType,
      ok,
      clientIp,
      userAgent: short(req.headers.get("user-agent"), 255),
      path: short(pathname, 255),
      details: detailText,
    });
}

export async function getLoginRateLimit(req: Request, now = Math.floor(Date.now() / 1000)): Promise<LoginRateLimit> {
  const { limit, windowSeconds } = loginRateLimitConfig();
  const clientIp = getClientIp(req);
  const since = now - windowSeconds;
  const [summary] = await db
    .select({
      attempts: sql<number>`count(*)`,
      firstAt: sql<number | null>`min(${schema.securityAuditLog.ts})`,
    })
    .from(schema.securityAuditLog)
    .where(
      and(
        eq(schema.securityAuditLog.eventType, "login_failure"),
        eq(schema.securityAuditLog.clientIp, clientIp),
        gte(schema.securityAuditLog.ts, since),
      ),
    )
    .limit(1);
  const attempts = Number(summary?.attempts ?? 0);
  const retryAfterSeconds =
    attempts >= limit && summary?.firstAt
      ? Math.max(1, summary.firstAt + windowSeconds - now)
      : 0;
  return {
    allowed: attempts < limit,
    attempts,
    remaining: Math.max(0, limit - attempts),
    retryAfterSeconds,
    limit,
    windowSeconds,
  };
}

/**
 * 公开状态页订阅按来源 IP 限流。该接口无需鉴权却会驱动服务端向任意地址发信，
 * 不限流等于把运维方的 SMTP 账号借给任何人群发。
 */
export async function getStatusSubscribeRateLimit(
  req: Request,
  now = Math.floor(Date.now() / 1000),
): Promise<LoginRateLimit> {
  const { limit, windowSeconds } = statusSubscribeRateLimitConfig();
  const clientIp = getClientIp(req);
  const since = now - windowSeconds;
  const [summary] = await db
    .select({
      attempts: sql<number>`count(*)`,
      firstAt: sql<number | null>`min(${schema.securityAuditLog.ts})`,
    })
    .from(schema.securityAuditLog)
    .where(
      and(
        eq(schema.securityAuditLog.eventType, "status_subscribe"),
        eq(schema.securityAuditLog.clientIp, clientIp),
        gte(schema.securityAuditLog.ts, since),
      ),
    )
    .limit(1);
  const attempts = Number(summary?.attempts ?? 0);
  const retryAfterSeconds =
    attempts >= limit && summary?.firstAt
      ? Math.max(1, summary.firstAt + windowSeconds - now)
      : 0;
  return {
    allowed: attempts < limit,
    attempts,
    remaining: Math.max(0, limit - attempts),
    retryAfterSeconds,
    limit,
    windowSeconds,
  };
}

export async function listSecurityAudit(limit = 100) {
  const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  return db
    .select()
    .from(schema.securityAuditLog)
    .orderBy(desc(schema.securityAuditLog.ts), desc(schema.securityAuditLog.id))
    .limit(safeLimit);
}
