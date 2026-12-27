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
  const list = await db
    .select()
    .from(schema.incidents)
    .where(eq(schema.incidents.targetId, id))
    .orderBy(desc(schema.incidents.startedAt), desc(schema.incidents.id))
    .limit(50);
  return Response.json({ incidents: list });
}
