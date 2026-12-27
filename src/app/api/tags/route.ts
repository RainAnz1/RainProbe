import { authEnabled, getAuthState } from "@/lib/admin-session";
import { db, dbReady, schema } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";
import { getTagsWithCount, validateTagName } from "@/lib/tags";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (authEnabled() && !getAuthState(req).authenticated) return Response.json({ error: "请先登录" }, { status: 401 });
  return Response.json({ tags: await getTagsWithCount() });
}

export async function POST(req: Request) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const body = (await req.json().catch(() => null)) as { name?: unknown } | null;
  const parsed = validateTagName(body?.name);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
  await dbReady;
  const [row] = await db
    .insert(schema.tags)
    .values({ name: parsed.name, createdAt: Math.floor(Date.now() / 1000) })
    .onConflictDoNothing({ target: schema.tags.name })
    .returning({ id: schema.tags.id });
  if (!row) {
    return Response.json({ error: "同名标签已存在" }, { status: 409 });
  }
  return Response.json({ id: row.id }, { status: 201 });
}
