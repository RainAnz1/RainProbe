import { asc, eq, inArray } from "drizzle-orm";
import { db, dbReady, schema, type Target } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";
import { parseIds } from "@/lib/validate";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  // 导出载荷包含 host / port / httpHostHeader 等内部信息，必须与其它管理接口同级鉴权。
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }

  const scopes = new URL(req.url).searchParams.getAll("ids");
  const ids = scopes.length === 1 ? parseIds(scopes[0].split(","), 500) : null;
  if (scopes.length && !ids?.length) {
    return Response.json({ error: "请指定 1 至 500 个有效的目标 ID" }, { status: 400 });
  }
  await dbReady;
  const { targets, targetTags, tags } = schema;
  // 单次查询读取同一时刻的配置和标签，不能因筛选参数无效而退回到全量导出。
  const rows = await db.select({ target: targets, tagId: tags.id, tagName: tags.name })
    .from(targets)
    .leftJoin(targetTags, eq(targetTags.targetId, targets.id))
    .leftJoin(tags, eq(tags.id, targetTags.tagId))
    .where(ids ? inArray(targets.id, ids) : undefined)
    .orderBy(asc(targets.id), asc(tags.name));
  const grouped = new Map<number, { target: Target; names: string[] }>();
  for (const { target, tagId, tagName } of rows) {
    const item = grouped.get(target.id) ?? { target, names: [] as string[] };
    if (tagName !== null) {
      if (tagId === target.tagId) item.names.unshift(tagName);
      else item.names.push(tagName);
    }
    grouped.set(target.id, item);
  }
  if (ids && grouped.size !== ids.length) {
    return Response.json({ error: "部分目标已不存在，请刷新后重新选择" }, { status: 409 });
  }

  const exported = Array.from(grouped.values(), ({ target: t, names }) => ({
    name: t.name,
    host: t.host,
    port: t.port,
    kind: t.kind,
    tags: names,
    checkMethod: t.checkMethod,
    httpScheme: t.httpScheme,
    httpPath: t.httpPath,
    httpMethod: t.httpMethod,
    httpHostHeader: t.httpHostHeader,
    expectedStatusMin: t.expectedStatusMin,
    expectedStatusMax: t.expectedStatusMax,
    timeoutMs: t.timeoutMs,
    retries: t.retries,
    recoveryThreshold: t.recoveryThreshold,
    alertsEnabled: t.alertsEnabled,
    alertDownEnabled: t.alertDownEnabled,
    alertSslEnabled: t.alertSslEnabled,
    alertGfwEnabled: t.alertGfwEnabled,
    quietStartMin: t.quietStartMin,
    quietEndMin: t.quietEndMin,
    maintenanceUntil: t.maintenanceUntil,
    alertEscalationEnabled: t.alertEscalationEnabled,
    alertEscalationSteps: t.alertEscalationSteps,
    enabled: t.enabled,
    sslMonitor: t.sslMonitor,
  }));

  const json = JSON.stringify({ version: 1, exportedAt: Math.floor(Date.now() / 1000), targets: exported }, null, 2);

  return new Response(json, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-store",
      "Content-Disposition": `attachment; filename="targets-export-${new Date().toISOString().slice(0, 10)}.json"`,
    },
  });
}
