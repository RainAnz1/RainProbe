import { isAuthorizedMutation } from "@/lib/auth";
import { listSubscribers, subscribe } from "@/lib/status-subscriptions";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  return Response.json({ subscribers: await listSubscribers() });
}

const URL_RE = /^https?:\/\/.+/;

export async function POST(req: Request) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json({ error: "请求体无效" }, { status: 400 });
  }

  const type = body.type;
  const endpoint = typeof body.endpoint === "string" ? body.endpoint.trim() : "";
  const webhookSecret = typeof body.webhookSecret === "string" ? body.webhookSecret.trim() || null : null;

  if (type === "webhook") {
    if (!endpoint || !URL_RE.test(endpoint)) {
      return Response.json({ error: "请提供有效的 Webhook URL" }, { status: 400 });
    }
    const result = await subscribe("webhook", endpoint, webhookSecret);
    return Response.json({ id: result.id, status: result.status }, { status: result.status === "created" ? 201 : 200 });
  }

  return Response.json({ error: "管理接口仅支持添加 webhook 类型订阅，邮箱订阅请通过公开接口" }, { status: 400 });
}
