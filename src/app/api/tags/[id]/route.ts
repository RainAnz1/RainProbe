import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";
import { validateTagName, refreshGroupNamesAfterTagChange } from "@/lib/tags";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

async function tagIdFromParams(params: Ctx["params"]): Promise<number | null> {
  const id = Number((await params).id);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export async function PATCH(req: Request, { params }: Ctx) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const id = await tagIdFromParams(params);
  if (id === null) return Response.json({ error: "invalid id" }, { status: 400 });
  const body = (await req.json().catch(() => null)) as { name?: unknown } | null;
  const parsed = validateTagName(body?.name);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });

  try {
    const [updated] = await db.update(schema.tags).set({ name: parsed.name }).where(eq(schema.tags.id, id)).returning({ id: schema.tags.id });
    if (!updated) return Response.json({ error: "标签不存在" }, { status: 404 });
    const affected = (await db
      .select({ targetId: schema.targetTags.targetId })
      .from(schema.targetTags)
      .where(eq(schema.targetTags.tagId, id))).map((r) => r.targetId);
    await refreshGroupNamesAfterTagChange(affected);
    return Response.json({ ok: true });
  } catch (error) {
    if ((error as { code?: string }).code === "SQLITE_CONSTRAINT_UNIQUE"
      || (error as { code?: string }).code === "23505") {
      return Response.json({ error: "同名标签已存在" }, { status: 409 });
    }
    throw error;
  }
}

export async function DELETE(req: Request, { params }: Ctx) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const id = await tagIdFromParams(params);
  if (id === null) return Response.json({ error: "invalid id" }, { status: 400 });

  const affected = (await db
    .select({ targetId: schema.targetTags.targetId })
    .from(schema.targetTags)
    .where(eq(schema.targetTags.tagId, id))).map((r) => r.targetId);
  await db.delete(schema.targetTags).where(eq(schema.targetTags.tagId, id));
  const [deleted] = await db.delete(schema.tags).where(eq(schema.tags.id, id)).returning({ id: schema.tags.id });
  if (!deleted) return Response.json({ error: "标签不存在" }, { status: 404 });
  await refreshGroupNamesAfterTagChange(affected);
  return Response.json({ ok: true, detachedTargets: affected.length });
}
