import { db, schema } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";
import { getTargetsWithStatus, summarize } from "@/lib/queries";
import { validateTargetInput } from "@/lib/validate";

export const dynamic = "force-dynamic";

export async function GET() {
  const rows = getTargetsWithStatus();
  return Response.json({ summary: summarize(rows), targets: rows });
}

export async function POST(req: Request) {
  if (!isAuthorizedMutation(req)) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const body = await req.json().catch(() => null);
  const parsed = validateTargetInput(body);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }
  const result = db
    .insert(schema.targets)
    .values({ ...parsed.value, createdAt: Math.floor(Date.now() / 1000) })
    .run();
  return Response.json({ id: Number(result.lastInsertRowid) }, { status: 201 });
}
