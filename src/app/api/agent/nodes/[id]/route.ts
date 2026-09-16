import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: Request, { params }: Ctx) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const { id } = await params;
  const [node] = await db.select().from(schema.probeNodes).where(eq(schema.probeNodes.id, id)).limit(1);
  if (!node) {
    return Response.json({ error: "节点不存在" }, { status: 404 });
  }
  let body: { name?: string; region?: string; isp?: string; enabled?: boolean };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  const updates: Record<string, unknown> = {};
  if (typeof body.name === "string") {
    const name = body.name.trim();
    if (!name || name.length > 64) {
      return Response.json({ error: "name invalid" }, { status: 400 });
    }
    updates.name = name;
  }
  if (typeof body.region === "string") updates.region = body.region.trim();
  if (typeof body.isp === "string") updates.isp = body.isp.trim();
  if (typeof body.enabled === "boolean") updates.enabled = body.enabled;

  if (Object.keys(updates).length === 0) {
    return Response.json({ error: "no fields to update" }, { status: 400 });
  }
  await db.update(schema.probeNodes).set(updates).where(eq(schema.probeNodes.id, id));
  return Response.json({ ok: true });
}

export async function DELETE(req: Request, { params }: Ctx) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const { id } = await params;
  const [node] = await db.select().from(schema.probeNodes).where(eq(schema.probeNodes.id, id)).limit(1);
  if (!node) {
    return Response.json({ error: "节点不存在" }, { status: 404 });
  }
  if (node.isBuiltin) {
    return Response.json({ error: "内置节点不可删除" }, { status: 400 });
  }
  await db.delete(schema.probeNodes).where(eq(schema.probeNodes.id, id));
  return Response.json({ ok: true });
}
