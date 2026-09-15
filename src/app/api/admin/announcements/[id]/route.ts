import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";
import { validateAnnouncementInput } from "@/lib/announcements";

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
  const body = await req.json().catch(() => null);
  const parsed = validateAnnouncementInput(body);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }
  const result = db
    .update(schema.announcements)
    .set({ ...parsed.value, updatedAt: Math.floor(Date.now() / 1000) })
    .where(eq(schema.announcements.id, id))
    .run();
  if (result.changes === 0) {
    return Response.json({ error: "公告不存在" }, { status: 404 });
  }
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
  const result = db.delete(schema.announcements).where(eq(schema.announcements.id, id)).run();
  if (result.changes === 0) {
    return Response.json({ error: "公告不存在" }, { status: 404 });
  }
  return Response.json({ ok: true });
}
