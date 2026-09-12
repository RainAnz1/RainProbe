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
  const list = db
    .select()
    .from(schema.incidents)
    .where(eq(schema.incidents.targetId, id))
    .orderBy(desc(schema.incidents.startedAt))
    .limit(50)
    .all();
  return Response.json({ incidents: list });
}
