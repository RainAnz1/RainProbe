import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";
import { validateTargetInput } from "@/lib/validate";
import { syncTargetTags } from "@/lib/tags";

export const dynamic = "force-dynamic";

interface ImportTarget {
  tags?: string[];
  [key: string]: unknown;
}

async function resolveTagNames(names: string[]): Promise<number[]> {
  const now = Math.floor(Date.now() / 1000);
  const ids: number[] = [];
  for (const name of names) {
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > 32) continue;
    await db.insert(schema.tags)
      .values({ name: trimmed, createdAt: now })
      .onConflictDoNothing({ target: schema.tags.name });
    const [tag] = await db.select({ id: schema.tags.id }).from(schema.tags).where(eq(schema.tags.name, trimmed)).limit(1);
    if (tag) ids.push(tag.id);
  }
  return ids;
}

export async function POST(req: Request) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json({ error: "请求体必须是 JSON 对象" }, { status: 400 });
  }

  const arr = Array.isArray(body) ? body : (body as { targets?: unknown }).targets;
  if (!Array.isArray(arr) || arr.length === 0) {
    return Response.json({ error: "缺少 targets 数组" }, { status: 400 });
  }
  if (arr.length > 500) {
    return Response.json({ error: "单次导入最多 500 个目标" }, { status: 400 });
  }

  const results: { index: number; id?: number; error?: string }[] = [];
  const now = Math.floor(Date.now() / 1000);

  for (let i = 0; i < arr.length; i++) {
    const raw = arr[i] as ImportTarget | null;
    if (!raw || typeof raw !== "object") {
      results.push({ index: i, error: "不是有效的对象" });
      continue;
    }

    const tagNames = Array.isArray(raw.tags) ? raw.tags.filter((t): t is string => typeof t === "string") : [];
    const tagIds = tagNames.length > 0 ? await resolveTagNames(tagNames) : [];

    const parsed = validateTargetInput({ ...raw, tagIds });
    if (!parsed.ok) {
      results.push({ index: i, error: parsed.error });
      continue;
    }

    const { tagIds: resolvedTagIds, tagId: _tagId, ...rest } = parsed.value;
    const [row] = await db
      .insert(schema.targets)
      .values({ ...rest, createdAt: now })
      .returning({ id: schema.targets.id });
    await syncTargetTags(row.id, resolvedTagIds);
    results.push({ index: i, id: row.id });
  }

  const created = results.filter((r) => r.id).length;
  const failed = results.filter((r) => r.error).length;

  return Response.json({
    ok: failed === 0,
    created,
    failed,
    results,
  }, { status: failed === 0 ? 201 : 207 });
}
