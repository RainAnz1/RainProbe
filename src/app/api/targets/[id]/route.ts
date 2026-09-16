import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";
import { getTargetById } from "@/lib/queries";
import { validateTargetInput } from "@/lib/validate";
import { resolveIncidentsForTargetSettings } from "@/lib/jobs/incidents";
import { syncTargetTags } from "@/lib/tags";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: Request, { params }: Ctx) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const { id: idRaw } = await params;
  const id = Number(idRaw);
  if (!Number.isInteger(id)) {
    return Response.json({ error: "invalid id" }, { status: 400 });
  }
  const existing = await getTargetById(id);
  if (!existing) {
    return Response.json({ error: "目标不存在" }, { status: 404 });
  }
  const body = await req.json().catch(() => null);
  const parsed = validateTargetInput(body);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }
  const { tagIds, tagId: _tagId, ...rest } = parsed.value;
  await db.update(schema.targets).set(rest).where(eq(schema.targets.id, id));
  await syncTargetTags(id, tagIds);
  await resolveIncidentsForTargetSettings(id, parsed.value);
  return Response.json({ ok: true });
}

export async function DELETE(req: Request, { params }: Ctx) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const { id: idRaw } = await params;
  const id = Number(idRaw);
  if (!Number.isInteger(id)) {
    return Response.json({ error: "invalid id" }, { status: 400 });
  }
  const [deleted] = await db.delete(schema.targets).where(eq(schema.targets.id, id)).returning({ id: schema.targets.id });
  if (!deleted) {
    return Response.json({ error: "目标不存在" }, { status: 404 });
  }
  return Response.json({ ok: true });
}
