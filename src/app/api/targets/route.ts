import { authEnabled, getAuthState } from "@/lib/admin-session";
import { createTarget, MissingTargetTag, TargetCommitUnknown } from "@/lib/create-target";
import { isAuthorizedMutation } from "@/lib/auth";
import { getTargetsWithStatus, summarize } from "@/lib/queries";
import { validateTargetInput } from "@/lib/validate";
import { StaleTag } from "@/lib/tags";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (authEnabled() && !getAuthState(req).authenticated) return Response.json({ error: "请先登录" }, { status: 401 });
  const rows = await getTargetsWithStatus();
  return Response.json({ summary: summarize(rows), targets: rows });
}

export async function POST(req: Request) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const body = await req.json().catch(() => null);
  const parsed = validateTargetInput(body);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }
  try {
    const id = await createTarget(parsed.value);
    return Response.json({ id }, { status: 201 });
  } catch (error) {
    if (error instanceof TargetCommitUnknown) {
      return Response.json({ error: "无法确认是否已创建，请先核对目标列表，避免重复添加" }, { status: 503 });
    }
    if (error instanceof MissingTargetTag || error instanceof StaleTag) {
      return Response.json({ code: "STALE_TAG", error: "所选标签已改名或删除，请刷新标签后重新选择。" }, { status: 409 });
    }
    throw error;
  }
}
