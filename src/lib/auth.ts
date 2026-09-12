import { timingSafeEqual } from "node:crypto";

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

export function adminTokenConfigured(): boolean {
  return Boolean(process.env.ADMIN_TOKEN);
}

export function verifyAdminToken(provided: string | null | undefined): boolean {
  const token = process.env.ADMIN_TOKEN;
  if (!token || !provided) return false;
  return safeEqual(provided, token);
}

function readCookie(req: Request, name: string): string | null {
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

/**
 * 可选的变更类 API 保护：设置 ADMIN_TOKEN 后，POST/PATCH/DELETE 接口需要
 * `Authorization: Bearer <token>`、`x-admin-token` 头，或登录页写入的
 * HttpOnly Cookie（供网页端 Dashboard 使用）。未设置时放行（本地开发/内网部署）。
 */
export function isAuthorizedMutation(req: Request): boolean {
  const token = process.env.ADMIN_TOKEN;
  if (!token) return true;
  const header = req.headers.get("authorization") ?? "";
  const provided = header.startsWith("Bearer ")
    ? header.slice(7).trim()
    : (req.headers.get("x-admin-token") ?? readCookie(req, "admin_token") ?? "");
  if (!provided) return false;
  return safeEqual(provided, token);
}
