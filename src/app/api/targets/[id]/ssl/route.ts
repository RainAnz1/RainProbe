import { desc, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const { id: idRaw } = await params;
  const id = Number(idRaw);
  if (!Number.isInteger(id)) {
    return Response.json({ error: "invalid id" }, { status: 400 });
  }
  const history = db
    .select()
    .from(schema.sslChecks)
    .where(eq(schema.sslChecks.targetId, id))
    .orderBy(desc(schema.sslChecks.ts))
    .limit(90)
    .all();
  return Response.json({ history });
}
