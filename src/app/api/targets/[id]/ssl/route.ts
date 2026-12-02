import { authEnabled, getAuthState } from "@/lib/admin-session";
import { desc, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  if (authEnabled() && !getAuthState(req).authenticated) return Response.json({ error: "请先登录" }, { status: 401 });
  const { id: idRaw } = await params;
  const id = Number(idRaw);
  if (!Number.isInteger(id)) {
    return Response.json({ error: "invalid id" }, { status: 400 });
  }
  const history = await db
    .select()
    .from(schema.sslChecks)
    .where(eq(schema.sslChecks.targetId, id))
    .orderBy(desc(schema.sslChecks.ts))
    .limit(90);
  return Response.json({ history });
}
