import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";
import { validateAnnouncementInput } from "@/lib/announcements";
import { dispatchToSubscribers } from "@/lib/status-subscriptions";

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
  const body = await req.json().catch(() => null);
  const parsed = validateAnnouncementInput(body);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }
  const [existing] = await db
    .select({ published: schema.announcements.published })
    .from(schema.announcements)
    .where(eq(schema.announcements.id, id))
    .limit(1);

  const [updated] = await db
    .update(schema.announcements)
    .set({ ...parsed.value, updatedAt: Math.floor(Date.now() / 1000) })
    .where(eq(schema.announcements.id, id))
    .returning({ id: schema.announcements.id });
  if (!updated) {
    return Response.json({ error: "公告不存在" }, { status: 404 });
  }

  if (parsed.value.published && existing && !existing.published) {
    dispatchToSubscribers({
      title: parsed.value.title,
      body: parsed.value.body,
      kind: "announcement",
      severity: parsed.value.severity,
      ts: Math.floor(Date.now() / 1000),
    }).catch((err) => console.error("[subscribers] announcement dispatch failed:", err));
  }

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
  const [deleted] = await db.delete(schema.announcements).where(eq(schema.announcements.id, id)).returning({ id: schema.announcements.id });
  if (!deleted) {
    return Response.json({ error: "公告不存在" }, { status: 404 });
  }
  return Response.json({ ok: true });
}
