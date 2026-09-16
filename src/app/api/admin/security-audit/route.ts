import { isAuthorizedMutation } from "@/lib/auth";
import { listSecurityAudit } from "@/lib/security-audit";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  return Response.json({ events: listSecurityAudit(100) });
}
