import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { authenticateAgent } from "@/lib/agent-auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const node = authenticateAgent(req);
  if (!node) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const targets = db
    .select({
      targetId: schema.targets.id,
      host: schema.targets.host,
      port: schema.targets.port,
      checkMethod: schema.targets.checkMethod,
      httpScheme: schema.targets.httpScheme,
      httpPath: schema.targets.httpPath,
      httpMethod: schema.targets.httpMethod,
      httpHostHeader: schema.targets.httpHostHeader,
      expectedStatusMin: schema.targets.expectedStatusMin,
      expectedStatusMax: schema.targets.expectedStatusMax,
      timeoutMs: schema.targets.timeoutMs,
      retries: schema.targets.retries,
    })
    .from(schema.targets)
    .where(eq(schema.targets.enabled, true))
    .all();

  return Response.json({
    tasks: targets,
    serverTime: Math.floor(Date.now() / 1000),
  });
}
