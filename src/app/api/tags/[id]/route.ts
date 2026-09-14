import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";
import { validateTagName } from "@/lib/tags";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

async function tagIdFromParams(params: Ctx["params"]): Promise<number | null> {
  const id = Number((await params).id);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export async function PATCH(req: Request, { params }: Ctx) {
  if (!isAuthorizedMutation(req)) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const id = await tagIdFromParams(params);
  if (id === null) return Response.json({ error: "invalid id" }, { status: 400 });
  const body = (await req.json().catch(() => null)) as { name?: unknown } | null;
  const parsed = validateTagName(body?.name);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });

  try {
    const changed = db.transaction((tx) => {
      const result = tx.update(schema.tags).set({ name: parsed.name }).where(eq(schema.tags.id, id)).run();
      if (result.changes === 0) return false;
      tx.update(schema.targets)
        .set({ groupName: parsed.name })
        .where(eq(schema.targets.tagId, id))
        .run();
      return true;
    });
    if (!changed) return Response.json({ error: "标签不存在" }, { status: 404 });
    return Response.json({ ok: true });
  } catch (error) {
    if ((error as { code?: string }).code === "SQLITE_CONSTRAINT_UNIQUE") {
      return Response.json({ error: "同名标签已存在" }, { status: 409 });
    }
    throw error;
  }
}

export async function DELETE(req: Request, { params }: Ctx) {
  if (!isAuthorizedMutation(req)) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const id = await tagIdFromParams(params);
  if (id === null) return Response.json({ error: "invalid id" }, { status: 400 });

  const result = db.transaction((tx) => {
    const targets = tx
      .update(schema.targets)
      .set({ tagId: null, groupName: "" })
      .where(eq(schema.targets.tagId, id))
      .run().changes;
    const deleted = tx.delete(schema.tags).where(eq(schema.tags.id, id)).run().changes;
    return { targets, deleted };
  });
  if (result.deleted === 0) return Response.json({ error: "标签不存在" }, { status: 404 });
  return Response.json({ ok: true, detachedTargets: result.targets });
}
