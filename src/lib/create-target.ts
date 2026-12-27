import { inArray } from "drizzle-orm";
import { db, dbReady, schema, sqlite } from "@/lib/db";
import { checkTagSelection, tagsForWrite } from "@/lib/tags";
import type { TargetInput } from "@/lib/validate";

const { targets, tags, targetTags } = schema;
type Writer = Pick<typeof db, "insert" | "select">;
type Tag = { id: number; name: string };

export class MissingTargetTag extends Error {}
export class TargetCommitUnknown extends Error {}

/** 普通新增使用本地标签 ID，配置导入使用名称。每个目标单独提交，关联失败时一并回滚。 */
export async function createTarget(input: TargetInput, names?: string[]): Promise<number> {
  await dbReady;
  const { tagIds, expectedTagNames, ...fields } = input;
  const createdAt = Math.floor(Date.now() / 1000);
  const ensureTags = (tx: Writer) => names?.length
    ? tx.insert(tags).values([...names].sort().map((name) => ({ name, createdAt }))).onConflictDoNothing({ target: tags.name })
    : null;
  const findTags = (tx: Writer) => (names ?? tagIds).length
    ? tagsForWrite(tx, names ? inArray(tags.name, names) : inArray(tags.id, tagIds))
    : null;
  function prepare(tx: Writer, found: Tag[]) {
    if (!names) checkTagSelection(found, tagIds, expectedTagNames);
    const ordered = names
      ? names.map((name) => found.find((tag) => tag.name === name))
      : tagIds.map((id) => found.find((tag) => tag.id === id));
    const ids = ordered.map((tag) => {
      if (!tag) throw new MissingTargetTag();
      return tag.id;
    });
    const insert = tx.insert(targets).values({
      ...fields, createdAt, tagId: ids[0] ?? null, groupName: ordered[0]?.name ?? "",
    }).returning({ id: targets.id });
    const link = (targetId: number) => ids.length
      ? tx.insert(targetTags).values(ids.map((tagId) => ({ targetId, tagId })))
      : null;
    return { insert, link };
  }

  if (sqlite) {
    return db.transaction((tx) => {
      ensureTags(tx)?.run();
      const { insert, link } = prepare(tx, findTags(tx)?.all() ?? []);
      const { id } = insert.get();
      link(id)?.run();
      return id;
    }, { behavior: "immediate" });
  }
  // PostgreSQL 在回调返回后提交。此时断连可能只是丢失了提交确认，不能列为可重试的失败项。
  let readyToCommit = false;
  try {
    return await db.transaction(async (tx) => {
      await ensureTags(tx);
      const { insert, link } = prepare(tx, (await findTags(tx)) ?? []);
      const [{ id }] = await insert;
      await link(id);
      readyToCommit = true;
      return id;
    });
  } catch (error) {
    if (readyToCommit) throw new TargetCommitUnknown();
    throw error;
  }
}
