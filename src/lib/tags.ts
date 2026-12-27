import { asc, count, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { db, dbReady, schema, sqlite } from "@/lib/db";

export interface TagWithCount {
  id: number;
  name: string;
  createdAt: number;
  targetCount: number;
}

export function validateTagName(value: unknown): { ok: true; name: string } | { ok: false; error: string } {
  const name = typeof value === "string" ? value.trim() : "";
  if (name.length < 1 || name.length > 32) {
    return { ok: false, error: "标签名称必填，且不超过 32 个字符" };
  }
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    return { ok: false, error: "标签名称不能包含控制字符" };
  }
  return { ok: true, name };
}

export async function getTagsWithCount(): Promise<TagWithCount[]> {
  await dbReady;
  return db
    .select({
      id: schema.tags.id,
      name: schema.tags.name,
      createdAt: schema.tags.createdAt,
      targetCount: count(schema.targetTags.targetId),
    })
    .from(schema.tags)
    .leftJoin(schema.targetTags, eq(schema.targetTags.tagId, schema.tags.id))
    .groupBy(schema.tags.id)
    .orderBy(asc(schema.tags.name));
}

/** 获取一个目标关联的所有标签。 */
export async function getTargetTags(targetId: number): Promise<{ id: number; name: string }[]> {
  await dbReady;
  return db
    .select({ id: schema.tags.id, name: schema.tags.name })
    .from(schema.targetTags)
    .innerJoin(schema.tags, eq(schema.tags.id, schema.targetTags.tagId))
    .where(eq(schema.targetTags.targetId, targetId))
    .orderBy(asc(schema.tags.name));
}

/** 先锁标签再写目标，防止并发改名或删除后仍把旧名称保存为主分组。SQLite 使用立即写事务。 */
export function tagsForWrite(tx: Pick<typeof db, "select">, filter: SQL) {
  const { tags } = schema;
  return tx.select({ id: tags.id, name: tags.name }).from(tags)
    .where(sqlite ? filter : sql`${filter} ORDER BY ${tags.id} FOR SHARE`);
}

export class StaleTag extends Error {}

/** 在写事务已锁定标签后核对选择时的名称，不能依赖数据库的返回顺序。 */
export function checkTagSelection(
  tags: { id: number; name: string }[], ids: number[], expectedNames?: string[],
) {
  if (expectedNames && ids.some((id, i) => tags.find((tag) => tag.id === id)?.name !== expectedNames[i])) {
    throw new StaleTag();
  }
}

/** name 为 null 时删除标签。返回关联的目标数，标签不存在时返回 null。 */
export async function changeTag(
  id: number,
  name: string | null,
  expected?: Pick<TagWithCount, "name" | "targetCount">,
): Promise<number | null> {
  await dbReady;
  const { tags, targets, targetTags } = schema;
  type Writer = Pick<typeof db, "select" | "update" | "delete">;
  const match = eq(tags.id, id);
  const lock = (tx: Writer) => tx.select({ name: tags.name }).from(tags)
    .where(sqlite ? match : sql`${match} FOR UPDATE`);
  const write = (tx: Writer) => name === null
    ? tx.delete(tags).where(match)
    : tx.update(tags).set({ name }).where(match);

  // 删除前仍能识别主标签和全部关联。仅给丢失主标签的目标按名称补选。
  const primary = eq(targets.tagId, id);
  const fallback = sql`from target_tags tt join tags t on t.id = tt.tag_id
    where tt.target_id = ${targets.id} and tt.tag_id <> ${id} order by t.name, t.id limit 1`;
  const nextName = name ?? sql`coalesce((select t.name ${fallback}), '')`;
  function sync(tx: Writer, tag: { name: string }) {
    if (expected && tag.name !== expected.name) throw new StaleTag();
    const linked = tx.select({ id: targetTags.targetId }).from(targetTags).where(eq(targetTags.tagId, id));
    return tx.update(targets).set({
      tagId: name === null
        ? sql`case when ${primary} then (select t.id ${fallback}) else ${targets.tagId} end`
        : undefined,
      groupName: sql`case when ${primary} then ${nextName} else ${targets.groupName} end`,
      settingsRevision: sql`${targets.settingsRevision} + 1`,
    }).where(or(primary, inArray(targets.id, linked))).returning({ id: targets.id });
  }
  // 复用本次实际更新的目标数。数量与确认时不符则回滚主标签、分组和配置版本。
  function checkCount(affected: number) {
    if (expected && affected !== expected.targetCount) throw new StaleTag();
  }

  // SQLite 立即获取写锁，PostgreSQL 锁定标签行；删除后由外键级联解除关联。
  if (sqlite) {
    return db.transaction((tx) => {
      const tag = lock(tx).get();
      if (!tag) return null;
      const affected = sync(tx, tag).all().length;
      checkCount(affected);
      write(tx).run();
      return affected;
    }, { behavior: "immediate" });
  }
  return db.transaction(async (tx) => {
    if (name === null) {
      // 等正在关联标签的事务提交，再用新快照补选主标签。期间允许普通查询，禁止候选标签改名或删除。
      const pg = tx as typeof tx & Pick<typeof db, "execute">;
      await pg.execute(sql`LOCK TABLE tags IN EXCLUSIVE MODE`);
    }
    const [tag] = await lock(tx);
    if (!tag) return null;
    const affected = (await sync(tx, tag)).length;
    checkCount(affected);
    await write(tx);
    return affected;
  });
}

/** @deprecated 仅兼容旧版单标签调用方。 */
export async function resolveTargetTag(
  tagId: number | null,
  legacyGroupName: string,
): Promise<{ tagId: number | null; groupName: string } | null> {
  await dbReady;
  if (tagId !== null) {
    const [tag] = await db.select().from(schema.tags).where(eq(schema.tags.id, tagId)).limit(1);
    return tag ? { tagId: tag.id, groupName: tag.name } : null;
  }
  if (!legacyGroupName) return { tagId: null, groupName: "" };

  await db.insert(schema.tags)
    .values({ name: legacyGroupName, createdAt: Math.floor(Date.now() / 1000) })
    .onConflictDoNothing({ target: schema.tags.name });
  const [tag] = await db.select().from(schema.tags).where(eq(schema.tags.name, legacyGroupName)).limit(1);
  return tag ? { tagId: tag.id, groupName: tag.name } : null;
}
