import { confirmSubscriber } from "@/lib/status-subscriptions";
import { getStatusPageConfig } from "@/lib/status-page";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const config = await getStatusPageConfig();
  if (!config.enabled) {
    return Response.json({ error: "状态页未启用" }, { status: 404 });
  }

  const { searchParams } = new URL(req.url);
  const token = searchParams.get("token") ?? "";
  if (!token) {
    return Response.json({ error: "缺少确认令牌" }, { status: 400 });
  }

  const ok = await confirmSubscriber(token);
  if (!ok) {
    return Response.json({ error: "令牌无效或已过期" }, { status: 404 });
  }

  return new Response(
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>订阅确认</title></head>` +
    `<body style="font-family:sans-serif;text-align:center;padding:4rem">` +
    `<h2>订阅确认成功</h2><p>您将收到状态变更通知邮件。</p></body></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}
