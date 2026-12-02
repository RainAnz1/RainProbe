import { authEnabled, getAuthState } from "@/lib/admin-session";
import { db, schema } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";
import { getTargetsWithStatus, summarize } from "@/lib/queries";
import { validateTargetInput } from "@/lib/validate";
import { syncTargetTags } from "@/lib/tags";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (authEnabled() && !getAuthState(req).authenticated) return Response.json({ error: "请先登录" }, { status: 401 });
  const rows = await getTargetsWithStatus();
  return Response.json({ summary: summarize(rows), targets: rows });
}

export async function POST(req: Request) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const body = await req.json().catch(() => null);
  const parsed = validateTargetInput(body);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }
  const { tagIds, tagId: _tagId, ...rest } = parsed.value;
  const [row] = await db
    .insert(schema.targets)
    .values({ ...rest, createdAt: Math.floor(Date.now() / 1000) })
    .returning({ id: schema.targets.id });
  await syncTargetTags(row.id, tagIds);
  return Response.json({ id: row.id }, { status: 201 });
}
