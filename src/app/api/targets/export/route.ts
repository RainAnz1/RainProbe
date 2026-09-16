import { asc } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  // 导出载荷包含 host / port / httpHostHeader 等内部信息，必须与其它管理接口同级鉴权。
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }

  const targets = await db.select().from(schema.targets).orderBy(asc(schema.targets.id));
  const allJunctions = await db.select().from(schema.targetTags);
  const tags = await db.select().from(schema.tags).orderBy(asc(schema.tags.id));

  const tagMap = new Map(tags.map((t) => [t.id, t.name]));
  const junctionByTarget = new Map<number, string[]>();
  for (const j of allJunctions) {
    const name = tagMap.get(j.tagId);
    if (!name) continue;
    const arr = junctionByTarget.get(j.targetId) ?? [];
    arr.push(name);
    junctionByTarget.set(j.targetId, arr);
  }

  const exported = targets.map((t) => ({
    name: t.name,
    host: t.host,
    port: t.port,
    kind: t.kind,
    tags: junctionByTarget.get(t.id) ?? [],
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
    publicEnabled: t.publicEnabled,
    publicName: t.publicName,
    enabled: t.enabled,
    sslMonitor: t.sslMonitor,
  }));

  const json = JSON.stringify({ version: 1, exportedAt: Math.floor(Date.now() / 1000), targets: exported }, null, 2);

  return new Response(json, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="targets-export-${new Date().toISOString().slice(0, 10)}.json"`,
    },
  });
}
