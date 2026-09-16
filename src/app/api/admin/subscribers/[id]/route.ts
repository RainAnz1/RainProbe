import { isAuthorizedMutation } from "@/lib/auth";
import { deleteSubscriber } from "@/lib/status-subscriptions";

export const dynamic = "force-dynamic";

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }

  const { id: raw } = await params;
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    return Response.json({ error: "无效的订阅 ID" }, { status: 400 });
  }

  const ok = await deleteSubscriber(id);
  if (!ok) {
    return Response.json({ error: "订阅不存在" }, { status: 404 });
  }

  return Response.json({ ok: true });
}
