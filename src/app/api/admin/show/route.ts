import { eq } from "drizzle-orm";
import { adminTokenConfigured, authEnabled, isAuthorizedMutation } from "@/lib/auth";
import { db, dbReady, schema } from "@/lib/db";

export async function PUT(req: Request) {
  if (!(await isAuthorizedMutation(req))) return Response.json({ error: "请先登录" }, { status: 401 });
  const input = await req.json().catch(() => null);
  if (!input || typeof input !== "object") return Response.json({ error: "设置无效" }, { status: 400 });
  await dbReady;
  const publishing = input.enabled === true || (typeof input.alias === "string" && input.alias.trim() !== "");
  if (publishing && !(authEnabled() && adminTokenConfigured())) {
    return Response.json({ error: "发布服务需要先启用后台登录并配置管理员密码" }, { status: 409 });
  }
  if (typeof input.enabled === "boolean") {
    await db
      .insert(schema.showSettings)
      .values({ id: 1, enabled: input.enabled })
      .onConflictDoUpdate({ target: schema.showSettings.id, set: { enabled: input.enabled } });
  } else {
    if (!Number.isSafeInteger(input.targetId) || typeof input.alias !== "string" || input.alias.length > 64) {
      return Response.json({ error: "目标或公开名称无效" }, { status: 400 });
    }
    const id = input.targetId;
    const alias = input.alias.trim();
    if (alias) {
      const [row] = await db
        .select({ id: schema.targets.id })
        .from(schema.targets)
        .where(eq(schema.targets.id, id));
      if (!row) return Response.json({ error: "目标不存在" }, { status: 404 });
      await db
        .insert(schema.showTargets)
        .values({ targetId: id, alias })
        .onConflictDoUpdate({ target: schema.showTargets.targetId, set: { alias } });
    } else {
      await db.delete(schema.showTargets).where(eq(schema.showTargets.targetId, id));
    }
  }
  return Response.json({ ok: true });
}
