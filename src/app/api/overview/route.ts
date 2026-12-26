import { authEnabled, getAuthState } from "@/lib/admin-session";
import { getOverviewSummary } from "@/lib/queries";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (authEnabled() && !getAuthState(req).authenticated) return Response.json({ error: "请先登录" }, { status: 401 });
  const generatedAt = Math.floor(Date.now() / 1000);
  return Response.json({
    summary: await getOverviewSummary(generatedAt),
    generatedAt,
  });
}
