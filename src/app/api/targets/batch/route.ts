import { inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";
import { syncTargetTags } from "@/lib/tags";

export const dynamic = "force-dynamic";

type BatchAction =
  | { action: "delete"; ids: number[] }
  | { action: "enable"; ids: number[] }
  | { action: "disable"; ids: number[] }
  | { action: "setTags"; ids: number[]; tagIds: number[] };

function parseBatchBody(body: unknown): BatchAction | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const action = b.action;
  if (typeof action !== "string") return null;
  if (!Array.isArray(b.ids) || b.ids.length === 0) return null;
  const ids = b.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (ids.length === 0) return null;
  if (ids.length > 200) return null;

  switch (action) {
    case "delete":
    case "enable":
    case "disable":
      return { action, ids };
    case "setTags": {
      if (!Array.isArray(b.tagIds)) return null;
      const tagIds = b.tagIds.map(Number).filter((n) => Number.isInteger(n) && n > 0);
      if (tagIds.length > 20) return null;
      return { action, ids, tagIds };
    }
    default:
      return null;
  }
}

export async function POST(req: Request) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const body = await req.json().catch(() => null);
  const parsed = parseBatchBody(body);
  if (!parsed) {
    return Response.json({ error: "无效的批量操作参数" }, { status: 400 });
  }

  let affected = 0;

  switch (parsed.action) {
    case "delete":
      await db.delete(schema.targetTags)
        .where(inArray(schema.targetTags.targetId, parsed.ids));
      affected = (await db.delete(schema.targets)
        .where(inArray(schema.targets.id, parsed.ids))
        .returning({ id: schema.targets.id })).length;
      break;
    case "enable":
      affected = (await db
        .update(schema.targets)
        .set({ enabled: true })
        .where(inArray(schema.targets.id, parsed.ids))
        .returning({ id: schema.targets.id })).length;
      break;
    case "disable":
      affected = (await db
        .update(schema.targets)
        .set({ enabled: false })
        .where(inArray(schema.targets.id, parsed.ids))
        .returning({ id: schema.targets.id })).length;
      break;
    case "setTags":
      for (const id of parsed.ids) {
        await syncTargetTags(id, parsed.tagIds);
      }
      affected = parsed.ids.length;
      break;
  }

  return Response.json({ ok: true, affected });
}
