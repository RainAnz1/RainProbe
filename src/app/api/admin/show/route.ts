import { eq, sql } from "drizzle-orm";
import { adminTokenConfigured, authEnabled, isAuthorizedMutation } from "@/lib/auth";
import { db, dbReady, schema, sqlite } from "@/lib/db";
import { isShowGroupId, parseShowGroups, readShowSettings } from "@/lib/show-settings";

function invalid(error: string) {
  return Response.json({ error }, { status: 400 });
}

export async function PUT(req: Request) {
  if (!(await isAuthorizedMutation(req))) return Response.json({ error: "请先登录" }, { status: 401 });
  const input = await req.json().catch(() => null);
  if (!input || typeof input !== "object" || Array.isArray(input)) return invalid("设置无效");

  const updatingTarget = "targetId" in input;
  const publishing = updatingTarget
    ? (input.published ?? (typeof input.alias === "string" && input.alias.trim() !== "")) === true
    : input.enabled === true || input.showAddresses === true;
  if (publishing && !(authEnabled() && adminTokenConfigured())) {
    return Response.json({ error: "发布服务需要先启用后台登录并配置管理员密码" }, { status: 409 });
  }

  await dbReady;
  if (updatingTarget) {
    if (
      !Number.isSafeInteger(input.targetId) || input.targetId < 1
      || typeof input.alias !== "string" || input.alias.length > 64
      || ("published" in input && typeof input.published !== "boolean")
      || ("showAddress" in input && typeof input.showAddress !== "boolean")
      || ("expectedHost" in input && typeof input.expectedHost !== "string")
      || ("groupId" in input && input.groupId !== null && !isShowGroupId(input.groupId))
    ) return invalid("目标或公开设置无效");

    const targetId: number = input.targetId;
    const alias = input.alias.trim();
    const published: boolean = input.published ?? Boolean(alias);
    if (published && !alias) return invalid("请填写对外名称");
    if (!alias && !("published" in input)) {
      await db.delete(schema.showTargets).where(eq(schema.showTargets.targetId, targetId));
      return Response.json({ ok: true });
    }
    const [target] = await db.select({ host: schema.targets.host }).from(schema.targets).where(eq(schema.targets.id, targetId));
    if (!target) return Response.json({ error: "目标不存在" }, { status: 404 });
    if (input.groupId != null && !(await readShowSettings()).groups.some((group) => group.id === input.groupId)) {
      return invalid("公开分组不存在，请刷新后重试");
    }
    const change = {
      alias,
      published,
      ...("groupId" in input ? { groupId: input.groupId as string | null } : {}),
      ...("showAddress" in input ? { showAddress: input.showAddress as boolean } : {}),
    };
    // 勾选公开地址时，管理员看到的主机和保存时的主机必须相同。
    const insert = db.insert(schema.showTargets);
    const write = input.showAddress === true
      ? insert.select(sql`
          SELECT id, ${alias}, ${published ? sql`true` : sql`false`}, true, ${input.groupId ?? null}
          FROM targets WHERE id = ${targetId} AND host = ${input.expectedHost ?? target.host}
          ${sqlite ? sql`` : sql`FOR SHARE`}`)
      : insert.values({ targetId, ...change });
    const [saved] = await write.onConflictDoUpdate({ target: schema.showTargets.targetId, set: change })
      .returning({ id: schema.showTargets.targetId });
    if (!saved) {
      return Response.json({ error: "目标地址已变更，请刷新并核对地址后再公开" }, { status: 409 });
    }
  } else {
    const change: Partial<typeof schema.showSettings.$inferInsert> = {};
    for (const key of ["enabled", "showAddresses", "showLatency"] as const) {
      if (!(key in input)) continue;
      if (typeof input[key] !== "boolean") return invalid("公开开关无效");
      change[key] = input[key];
    }
    if ("groups" in input) {
      const groups = parseShowGroups(input.groups);
      if (!groups) return invalid("分组名称或顺序无效，名称不可重复");
      change.groupsJson = JSON.stringify(groups);
    }
    if (Object.keys(change).length === 0) return invalid("设置无效");
    await db.insert(schema.showSettings)
      .values({ id: 1, ...change })
      .onConflictDoUpdate({ target: schema.showSettings.id, set: change });
  }
  return Response.json({ ok: true });
}
