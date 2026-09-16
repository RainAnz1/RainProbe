import { db, schema } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";
import { listAnnouncements, validateAnnouncementInput } from "@/lib/announcements";
import { dispatchToSubscribers } from "@/lib/status-subscriptions";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  // 列表含未发布草稿，属于管理信息，不能走公开接口。
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  return Response.json({ announcements: await listAnnouncements() });
}

export async function POST(req: Request) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const body = await req.json().catch(() => null);
  const parsed = validateAnnouncementInput(body);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }
  const now = Math.floor(Date.now() / 1000);
  const [row] = await db
    .insert(schema.announcements)
    .values({ ...parsed.value, createdAt: now, updatedAt: now })
    .returning({ id: schema.announcements.id });
  const newId = row.id;

  if (parsed.value.published) {
    dispatchToSubscribers({
      title: parsed.value.title,
      body: parsed.value.body,
      kind: "announcement",
      severity: parsed.value.severity,
      ts: now,
    }).catch((err) => console.error("[subscribers] announcement dispatch failed:", err));
  }

  return Response.json({ id: newId }, { status: 201 });
}
