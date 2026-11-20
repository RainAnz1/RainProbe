import { isAuthorizedMutation } from "@/lib/auth";
import { getTargetById } from "@/lib/queries";
import { probeTarget } from "@/lib/jobs/probe";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** 立即对目标执行一次探测（不等 5 分钟周期） */
export async function POST(req: Request, { params }: Ctx) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const { id: idRaw } = await params;
  const id = Number(idRaw);
  if (!Number.isInteger(id)) {
    return Response.json({ error: "invalid id" }, { status: 400 });
  }
  const target = await getTargetById(id);
  if (!target) {
    return Response.json({ error: "目标不存在" }, { status: 404 });
  }

  return Response.json(await probeTarget(target));
}
