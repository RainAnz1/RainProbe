import { db, schema } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";
import { getTargetsWithStatus, summarize } from "@/lib/queries";
import { validateTargetInput } from "@/lib/validate";
import { resolveTargetTag } from "@/lib/tags";

export const dynamic = "force-dynamic";

export async function GET() {
  const rows = getTargetsWithStatus();
  return Response.json({ summary: summarize(rows), targets: rows });
}

export async function POST(req: Request) {
  if (!isAuthorizedMutation(req)) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const body = await req.json().catch(() => null);
  const parsed = validateTargetInput(body);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }
  const tag = resolveTargetTag(parsed.value.tagId, parsed.value.groupName);
  if (!tag) return Response.json({ error: "标签不存在" }, { status: 400 });
  const result = db
    .insert(schema.targets)
    .values({ ...parsed.value, ...tag, createdAt: Math.floor(Date.now() / 1000) })
    .run();
  return Response.json({ id: Number(result.lastInsertRowid) }, { status: 201 });
}
