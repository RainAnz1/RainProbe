export * from "@/lib/admin-session";
import { getAuthState } from "@/lib/admin-session";
import { recordSecurityAudit } from "@/lib/security-audit";

/** 拒绝管理操作时按来源与路径记录安全审计。 */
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
