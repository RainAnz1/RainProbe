import { authEnabled, getAuthState } from "@/lib/admin-session";
import { getTargetsWithStatus, summarize } from "@/lib/queries";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (authEnabled() && !getAuthState(req).authenticated) return Response.json({ error: "请先登录" }, { status: 401 });
  const rows = await getTargetsWithStatus();
  return Response.json({
    summary: summarize(rows),
    generatedAt: Math.floor(Date.now() / 1000),
  });
}
