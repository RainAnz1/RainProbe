import { isAuthorizedMutation } from "@/lib/auth";
import {
  clearFeishuSettings,
  feishuSettingsStatus,
  parseFeishuSettings,
  saveFeishuSettings,
} from "@/lib/feishu-settings";

export const dynamic = "force-dynamic";

function json(data: object, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(req: Request) {
  if (!(await isAuthorizedMutation(req))) return json({ error: "未授权" }, 401);
  return json(feishuSettingsStatus());
}

export async function PUT(req: Request) {
  if (!(await isAuthorizedMutation(req))) return json({ error: "未授权" }, 401);
  if (req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return json({ error: "需要 JSON 请求。" }, 415);
  }
  const settings = parseFeishuSettings(await req.json().catch(() => null));
  if (!settings) return json({ error: "请输入飞书群自定义机器人的 HTTPS Webhook 地址和有效的签名密钥（可选）。" }, 400);
  try {
    await saveFeishuSettings(settings);
    return json(feishuSettingsStatus());
  } catch {
    return json({ error: "无法保存飞书设置，请检查数据目录是否可写。" }, 500);
  }
}

export async function DELETE(req: Request) {
  if (!(await isAuthorizedMutation(req))) return json({ error: "未授权" }, 401);
  try {
    await clearFeishuSettings();
    return json(feishuSettingsStatus());
  } catch {
    return json({ error: "无法清除飞书设置，请检查数据目录是否可写。" }, 500);
  }
}
