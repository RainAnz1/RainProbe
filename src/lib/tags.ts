import { asc, count, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";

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

/** 同步一个目标的标签关联：清除旧关联，插入新关联，更新 groupName 为第一个标签名。 */
export async function syncTargetTags(targetId: number, tagIds: number[]): Promise<void> {
  const unique = [...new Set(tagIds)];

  await db.delete(schema.targetTags).where(eq(schema.targetTags.targetId, targetId));

  if (unique.length > 0) {
    await db.insert(schema.targetTags)
      .values(unique.map((tagId) => ({ targetId, tagId })));
  }

  const [firstTag] = unique.length > 0
    ? await db.select({ name: schema.tags.name }).from(schema.tags).where(eq(schema.tags.id, unique[0])).limit(1)
    : [null];
  const groupName = firstTag?.name ?? "";

  await db.update(schema.targets)
    .set({ groupName, tagId: unique[0] ?? null })
    .where(eq(schema.targets.id, targetId));
}

/** 获取一个目标关联的所有标签。 */
export async function getTargetTags(targetId: number): Promise<{ id: number; name: string }[]> {
  return db
    .select({ id: schema.tags.id, name: schema.tags.name })
    .from(schema.targetTags)
    .innerJoin(schema.tags, eq(schema.tags.id, schema.targetTags.tagId))
    .where(eq(schema.targetTags.targetId, targetId))
    .orderBy(asc(schema.tags.name));
}

/** 删除标签后更新受影响目标的 groupName。 */
export async function refreshGroupNamesAfterTagChange(affectedTargetIds: number[]): Promise<void> {
  if (affectedTargetIds.length === 0) return;
  for (const tid of affectedTargetIds) {
    const [first] = await db
      .select({ name: schema.tags.name, tagId: schema.tags.id })
      .from(schema.targetTags)
      .innerJoin(schema.tags, eq(schema.tags.id, schema.targetTags.tagId))
      .where(eq(schema.targetTags.targetId, tid))
      .orderBy(asc(schema.tags.name))
      .limit(1);
    await db.update(schema.targets)
      .set({ groupName: first?.name ?? "", tagId: first?.tagId ?? null })
      .where(eq(schema.targets.id, tid));
  }
}

/** @deprecated 兼容旧调用方。新代码应使用 syncTargetTags。 */
export async function resolveTargetTag(
  tagId: number | null,
  legacyGroupName: string,
): Promise<{ tagId: number | null; groupName: string } | null> {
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
