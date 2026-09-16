import { getStatusPageConfig } from "@/lib/status-page";
import { subscribe, sendConfirmationEmail } from "@/lib/status-subscriptions";

export const dynamic = "force-dynamic";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(req: Request) {
  const config = await getStatusPageConfig();
  if (!config.enabled) {
    return Response.json({ error: "状态页未启用" }, { status: 404 });
  }

  const body = await req.json().catch(() => null);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email || !EMAIL_RE.test(email)) {
    return Response.json({ error: "请提供有效的邮箱地址" }, { status: 400 });
  }

  const result = await subscribe("email", email);

  if (result.status === "exists_confirmed") {
    return Response.json({ message: "该邮箱已订阅" });
  }

  if (result.status === "created") {
    try {
      await sendConfirmationEmail(result.id);
    } catch {
      // SMTP 发送失败不阻塞订阅创建，用户可重试
    }
  }

  return Response.json(
    { message: "确认邮件已发送，请查收邮箱并点击确认链接" },
    { status: result.status === "created" ? 201 : 200 },
  );
}
