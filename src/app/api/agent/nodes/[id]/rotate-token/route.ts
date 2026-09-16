import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";
import { generateToken, hashToken } from "@/lib/agent-auth";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, { params }: Ctx) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  const { id } = await params;
  const [node] = await db.select().from(schema.probeNodes).where(eq(schema.probeNodes.id, id)).limit(1);
  if (!node) {
    return Response.json({ error: "节点不存在" }, { status: 404 });
  }
  if (node.isBuiltin) {
    return Response.json({ error: "内置节点没有 Token" }, { status: 400 });
  }
  const token = generateToken();
  await db.update(schema.probeNodes)
    .set({ tokenHash: hashToken(token) })
    .where(eq(schema.probeNodes.id, id));
  return Response.json({ token });
}
