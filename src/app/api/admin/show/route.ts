import { and, eq, isNull, sql } from "drizzle-orm";
import { adminTokenConfigured, authEnabled, isAuthorizedMutation } from "@/lib/auth";
import { db, dbReady, schema, sqlite } from "@/lib/db";
import { isExpectedDisplay, isShowGroupId, parseShowGroups, readShowSettings } from "@/lib/show-settings";

function invalid(error: string) {
  return Response.json({ error }, { status: 400 });
}

function conflict() {
  return Response.json({ error: "目标地址或公开设置已变化，本次未保存。请核对最新设置后重试。" }, { status: 409 });
}

export async function PUT(req: Request) {
  if (!(await isAuthorizedMutation(req))) return Response.json({ error: "请先登录" }, { status: 401 });
  const input = await req.json().catch(() => null);
  if (!input || typeof input !== "object" || Array.isArray(input)) return invalid("设置无效");

  const updatingTarget = "targetId" in input;
  if (("expectedDisplay" in input && !updatingTarget)
      || ("expectedGroups" in input && (updatingTarget || !("groups" in input)))) {
    return invalid("公开设置校验参数无效");
  }
  const publishing = updatingTarget
    ? (input.published ?? (typeof input.alias === "string" && input.alias.trim() !== "")) === true
    : input.enabled === true || input.showAddresses === true;
  if (publishing && !(authEnabled() && adminTokenConfigured())) {
    return Response.json({ error: "发布服务需要先启用后台登录并配置管理员密码" }, { status: 409 });
  }

  await dbReady;
  if (updatingTarget) {
    const expected: unknown = input.expectedDisplay;
    if (expected !== undefined && !isExpectedDisplay(expected)) return invalid("原节点展示设置无效");
    if (
      !Number.isSafeInteger(input.targetId) || input.targetId < 1
      || typeof input.alias !== "string" || input.alias.length > 64
      || ("published" in input && typeof input.published !== "boolean")
      || ("showAddress" in input && typeof input.showAddress !== "boolean")
      || ("expectedHost" in input && typeof input.expectedHost !== "string")
      || (expected !== undefined && (!input.expectedHost || !("published" in input)))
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
      return expected === undefined ? invalid("公开分组不存在，请刷新后重试") : conflict();
    }
    const change = {
      alias,
      published,
      ...("groupId" in input ? { groupId: input.groupId as string | null } : {}),
      ...("showAddress" in input ? { showAddress: input.showAddress as boolean } : {}),
    };
    const display = schema.showTargets;
    // 在同一条写语句中核对主机。PG 还需阻止目标在写入完成前更换地址。
    const matchHost = sql`id = ${targetId} AND host = ${input.expectedHost ?? target.host}
      ${sqlite ? sql`` : sql`FOR SHARE`}`;
    if (expected) {
      // 旧页不能重新插入已撤下的节点，也不能在修改别名时恢复已关闭的地址展示。
      const [saved] = await db.update(display).set(change).where(and(
        eq(display.targetId, targetId), eq(display.alias, expected.alias),
        eq(display.published, expected.published), eq(display.showAddress, expected.showAddress),
        expected.groupId === null ? isNull(display.groupId) : eq(display.groupId, expected.groupId),
        sql`exists (select 1 from targets where ${matchHost})`,
      )).returning({ id: display.targetId });
      return saved ? Response.json({ ok: true }) : conflict();
    }
    const insert = db.insert(display);
    const write = expected === null || input.showAddress === true
      ? insert.select(sql`
          SELECT id, ${alias}, ${published ? sql`true` : sql`false`},
            ${input.showAddress ? sql`true` : sql`false`}, ${input.groupId ?? null}
          FROM targets WHERE ${matchHost}`)
      : insert.values({ targetId, ...change });
    // 首次设置仅允许插入。省略快照的旧客户端沿用原有的新增或更新行为。
    const [saved] = await (expected === null
      ? write.onConflictDoNothing({ target: display.targetId })
      : write.onConflictDoUpdate({ target: display.targetId, set: change })
    ).returning({ id: display.targetId });
    if (!saved) return conflict();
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
    const expected = "expectedGroups" in input ? parseShowGroups(input.expectedGroups) : undefined;
    if (expected === null) return invalid("原公开分组无效");
    const settings = schema.showSettings;
    const matches = expected && eq(settings.groupsJson, JSON.stringify(expected));
    // 从未保存过的实例以空分组开始，非空快照不能在记录消失后重新创建设置。
    const [saved] = expected?.length
      ? await db.update(settings).set(change).where(and(eq(settings.id, 1), matches)).returning({ id: settings.id })
      : await db.insert(settings).values({ id: 1, ...change })
          .onConflictDoUpdate({ target: settings.id, set: change, setWhere: matches }).returning({ id: settings.id });
    if (!saved) return conflict();
  }
  return Response.json({ ok: true });
}
