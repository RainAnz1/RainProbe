import { authEnabled, getAuthState } from "@/lib/admin-session";
import { desc, eq } from "drizzle-orm";
import { db, dbReady, schema } from "@/lib/db";
import { parsePositiveId } from "@/lib/validate";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  if (authEnabled() && !getAuthState(req).authenticated) return Response.json({ error: "请先登录" }, { status: 401 });
  const id = parsePositiveId((await params).id);
  if (id === null) {
    return Response.json({ error: "invalid id" }, { status: 400 });
  }
  await dbReady;
  const history = await db
    .select()
    .from(schema.sslChecks)
    .where(eq(schema.sslChecks.targetId, id))
    .orderBy(desc(schema.sslChecks.ts), desc(schema.sslChecks.id))
    .limit(90);
  return Response.json({ history });
}
