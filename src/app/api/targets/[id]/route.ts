import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";
import { getTargetById } from "@/lib/queries";
import { validateTargetInput } from "@/lib/validate";
import { resolveIncidentsForTargetSettings } from "@/lib/jobs/incidents";
import { resolveTargetTag } from "@/lib/tags";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: Request, { params }: Ctx) {
  if (!isAuthorizedMutation(req)) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const { id: idRaw } = await params;
  const id = Number(idRaw);
  if (!Number.isInteger(id)) {
    return Response.json({ error: "invalid id" }, { status: 400 });
  }
  const existing = getTargetById(id);
  if (!existing) {
    return Response.json({ error: "目标不存在" }, { status: 404 });
  }
  const body = await req.json().catch(() => null);
  const parsed = validateTargetInput(body);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }
  const tag = resolveTargetTag(parsed.value.tagId, parsed.value.groupName);
  if (!tag) return Response.json({ error: "标签不存在" }, { status: 400 });
  db.update(schema.targets).set({ ...parsed.value, ...tag }).where(eq(schema.targets.id, id)).run();
  resolveIncidentsForTargetSettings(id, parsed.value);
  return Response.json({ ok: true });
}

export async function DELETE(req: Request, { params }: Ctx) {
  if (!isAuthorizedMutation(req)) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const { id: idRaw } = await params;
  const id = Number(idRaw);
  if (!Number.isInteger(id)) {
    return Response.json({ error: "invalid id" }, { status: 400 });
  }
  const result = db.delete(schema.targets).where(eq(schema.targets.id, id)).run();
  if (result.changes === 0) {
    return Response.json({ error: "目标不存在" }, { status: 404 });
  }
  return Response.json({ ok: true });
}
