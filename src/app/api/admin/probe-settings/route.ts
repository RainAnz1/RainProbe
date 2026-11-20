import { isAuthorizedMutation } from "@/lib/auth";
import {
  MAX_PROBE_INTERVAL_MINUTES,
  MIN_PROBE_INTERVAL_MINUTES,
  parseProbeSettings,
  readProbeSettings,
  saveProbeSettings,
} from "@/lib/probe-settings";

export const dynamic = "force-dynamic";

function json(data: object, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(req: Request) {
  if (!(await isAuthorizedMutation(req))) return json({ error: "未授权" }, 401);
  return json(readProbeSettings());
}

export async function PUT(req: Request) {
  if (!(await isAuthorizedMutation(req))) return json({ error: "未授权" }, 401);
  if (req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return json({ error: "需要 JSON 请求。" }, 415);
  }
  const settings = parseProbeSettings(await req.json().catch(() => null));
  if (!settings) {
    return json({ error: `请输入 ${MIN_PROBE_INTERVAL_MINUTES} 到 ${MAX_PROBE_INTERVAL_MINUTES} 之间的整数分钟。` }, 400);
  }
  try {
    await saveProbeSettings(settings);
    return json(settings);
  } catch {
    return json({ error: "无法保存探测设置，请检查数据目录是否可写。" }, 500);
  }
}
