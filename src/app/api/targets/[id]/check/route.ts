import { db, schema } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";
import { getTargetById } from "@/lib/queries";
import { runProbeForTarget } from "@/lib/probes/dispatch";
import { errorText } from "@/lib/errors";
import { classifyProbeError } from "@/lib/probes/probe-error";
import type { PingOutcome } from "@/lib/probes/tcp";
import { reconcileDownIncident } from "@/lib/jobs/probe";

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

  const ts = Math.floor(Date.now() / 1000);
  let outcome: PingOutcome;
  try {
    outcome = await runProbeForTarget(target);
  } catch (err) {
    const error = errorText(err);
    outcome = { ok: false, latencyMs: null, error, errorKind: classifyProbeError(error) };
  }
  await db.insert(schema.probeResults)
    .values({
      targetId: target.id,
      ts,
      method: target.checkMethod,
      ok: outcome.ok,
      latencyMs: outcome.latencyMs,
      error: outcome.error ?? null,
      errorKind: outcome.ok ? null : (outcome.errorKind ?? classifyProbeError(outcome.error)),
      nodeId: "__local__",
    });
  // 立即探测应同步刷新宕机/恢复事件，不能让页面等到下一轮 5 分钟定时任务。
  await reconcileDownIncident(target);

  return Response.json({
    ok: outcome.ok,
    latencyMs: outcome.latencyMs,
    error: outcome.error ?? null,
    errorKind: outcome.ok ? null : (outcome.errorKind ?? classifyProbeError(outcome.error)),
  });
}
