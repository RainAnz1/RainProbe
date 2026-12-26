import { isAuthorizedMutation } from "@/lib/auth";
import { getTargetById } from "@/lib/queries";
import { probeTarget } from "@/lib/jobs/probe";
import { expectedSettingsRevision, parsePositiveId } from "@/lib/validate";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** 立即对目标执行一次探测（不等 5 分钟周期） */
export async function POST(req: Request, { params }: Ctx) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const id = parsePositiveId((await params).id);
  if (id === null) {
    return Response.json({ error: "invalid id" }, { status: 400 });
  }
  const target = await getTargetById(id);
  if (!target) {
    return Response.json({ error: "目标不存在" }, { status: 404 });
  }

  const expected = expectedSettingsRevision(req);
  if (expected === null) return Response.json({ error: "配置版本无效" }, { status: 400 });
  if (expected !== undefined && expected !== target.settingsRevision) {
    return Response.json({ error: "目标配置已更新，未发起探测。请核对后重试。" }, { status: 409 });
  }
  const result = await probeTarget(target);
  if (!result) {
    return Response.json({ error: "目标已变更，本次探测结果已忽略，请刷新后重试" }, { status: 409 });
  }
  return Response.json(result);
}
