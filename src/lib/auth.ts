import { timingSafeEqual } from "node:crypto";

/**
 * 可选的变更类 API 保护：设置 ADMIN_TOKEN 后，POST/PATCH/DELETE 接口需要
 * `Authorization: Bearer <token>` 或 `x-admin-token` 头；未设置时放行（本地开发/内网部署）。
 * 公网部署建议同时启用 Caddy Basic Auth 与该令牌。
 */
export function isAuthorizedMutation(req: Request): boolean {
  const token = process.env.ADMIN_TOKEN;
  if (!token) return true;
  const header = req.headers.get("authorization") ?? "";
  const provided = header.startsWith("Bearer ")
    ? header.slice(7).trim()
    : (req.headers.get("x-admin-token") ?? "");
  if (!provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}
