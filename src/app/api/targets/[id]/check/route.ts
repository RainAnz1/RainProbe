import { db, schema } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";
import { getTargetById } from "@/lib/queries";
import { runProbeForTarget } from "@/lib/probes/dispatch";
import { errorText } from "@/lib/errors";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** 立即对目标执行一次探测（不等 5 分钟周期） */
export async function POST(req: Request, { params }: Ctx) {
  if (!isAuthorizedMutation(req)) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const { id: idRaw } = await params;
  const id = Number(idRaw);
  if (!Number.isInteger(id)) {
    return Response.json({ error: "invalid id" }, { status: 400 });
  }
  const target = getTargetById(id);
  if (!target) {
    return Response.json({ error: "目标不存在" }, { status: 404 });
  }

  const ts = Math.floor(Date.now() / 1000);
  let outcome;
  try {
    outcome = await runProbeForTarget(target);
  } catch (err) {
    outcome = { ok: false, latencyMs: null, error: errorText(err) };
  }
  db.insert(schema.probeResults)
    .values({
      targetId: target.id,
      ts,
      method: target.checkMethod,
      ok: outcome.ok,
      latencyMs: outcome.latencyMs,
      error: outcome.error ?? null,
    })
    .run();

  return Response.json({
    ok: outcome.ok,
    latencyMs: outcome.latencyMs,
    error: outcome.error ?? null,
  });
}
