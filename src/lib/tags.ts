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

export function getTagsWithCount(): TagWithCount[] {
  return db
    .select({
      id: schema.tags.id,
      name: schema.tags.name,
      createdAt: schema.tags.createdAt,
      targetCount: count(schema.targets.id),
    })
    .from(schema.tags)
    .leftJoin(schema.targets, eq(schema.targets.tagId, schema.tags.id))
    .groupBy(schema.tags.id)
    .orderBy(asc(schema.tags.name))
    .all();
}

/** 新 API 使用 tagId；旧客户端传 groupName 时自动复用或创建同名标签。 */
export function resolveTargetTag(
  tagId: number | null,
  legacyGroupName: string,
): { tagId: number | null; groupName: string } | null {
  if (tagId !== null) {
    const tag = db.select().from(schema.tags).where(eq(schema.tags.id, tagId)).get();
    return tag ? { tagId: tag.id, groupName: tag.name } : null;
  }
  if (!legacyGroupName) return { tagId: null, groupName: "" };

  db.insert(schema.tags)
    .values({ name: legacyGroupName, createdAt: Math.floor(Date.now() / 1000) })
    .onConflictDoNothing({ target: schema.tags.name })
    .run();
  const tag = db.select().from(schema.tags).where(eq(schema.tags.name, legacyGroupName)).get();
  return tag ? { tagId: tag.id, groupName: tag.name } : null;
}
