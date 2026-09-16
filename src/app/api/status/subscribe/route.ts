import { getStatusPageConfig } from "@/lib/status-page";
import { subscribe, sendConfirmationEmail } from "@/lib/status-subscriptions";
import { getStatusSubscribeRateLimit, recordSecurityAudit } from "@/lib/security-audit";

export const dynamic = "force-dynamic";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// 无论邮箱是新建、待确认还是已确认都回同一句话：公开接口不应该成为
// "这个地址是否订阅了我们" 的查询工具。
const GENERIC_OK = "如果该邮箱可用，确认邮件已发送，请查收邮箱并点击确认链接";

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

  const rate = await getStatusSubscribeRateLimit(req);
  if (!rate.allowed) {
    return Response.json(
      { error: "订阅请求过于频繁，请稍后再试" },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds || rate.windowSeconds) } },
    );
  }
  await recordSecurityAudit(req, "status_subscribe", true);

  const result = await subscribe("email", email);

  if (result.status === "created") {
    try {
      await sendConfirmationEmail(result.id);
    } catch {
      // SMTP 发送失败不阻塞订阅创建，用户可重试
    }
  }

  return Response.json(
    { message: GENERIC_OK },
    { status: result.status === "created" ? 201 : 200 },
  );
}
