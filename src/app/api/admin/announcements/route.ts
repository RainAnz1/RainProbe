import { db, schema } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";
import { listAnnouncements, validateAnnouncementInput } from "@/lib/announcements";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  // 列表含未发布草稿，属于管理信息，不能走公开接口。
  if (!isAuthorizedMutation(req)) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  return Response.json({ announcements: listAnnouncements() });
}

export async function POST(req: Request) {
  if (!isAuthorizedMutation(req)) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const body = await req.json().catch(() => null);
  const parsed = validateAnnouncementInput(body);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }
  const now = Math.floor(Date.now() / 1000);
  const result = db
    .insert(schema.announcements)
    .values({ ...parsed.value, createdAt: now, updatedAt: now })
    .run();
  return Response.json({ id: Number(result.lastInsertRowid) }, { status: 201 });
}
