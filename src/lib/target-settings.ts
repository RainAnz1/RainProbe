import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { TargetAlertKind } from "@/lib/alert-rules";
import { db, dbReady, schema, sqlite, type NewTarget, type Target } from "@/lib/db";
import { checkTagSelection, tagsForWrite } from "@/lib/tags";
import type { TargetInput } from "@/lib/validate";

const { targets, incidents, showTargets, targetTags } = schema;
const ALL_CHECKS: TargetAlertKind[] = ["down", "ssl", "gfw"];

/** 检查对象改变时重新采样。名称、标签、告警规则和恢复阈值均不影响探测对象。 */
function changedChecks(before: Target, after: TargetInput): TargetAlertKind[] {
  if (before.host !== after.host || (!before.enabled && after.enabled)) return ALL_CHECKS;
  const changed: TargetAlertKind[] = [];
  const portChanged = before.port !== after.port;
  const hostHeaderChanged = before.httpHostHeader !== after.httpHostHeader;
  const httpChanged = after.checkMethod === "http" && (
    hostHeaderChanged || before.httpMethod !== after.httpMethod ||
    before.httpScheme !== after.httpScheme || before.httpPath !== after.httpPath ||
    before.expectedStatusMin !== after.expectedStatusMin || before.expectedStatusMax !== after.expectedStatusMax
  );
  if (before.checkMethod !== after.checkMethod || (portChanged && after.checkMethod !== "icmp") || httpChanged) {
    changed.push("down");
  }
  if (portChanged || hostHeaderChanged || before.sslMonitor !== after.sslMonitor) changed.push("ssl");
  return changed;
}

type Writer = Pick<typeof db, "update" | "delete" | "insert">;
type TargetUpdate = { [K in keyof NewTarget]?: NewTarget[K] | SQL };
class TargetsChanged extends Error {}
type Selection = ReadonlyMap<number, number>;
export class StaleSelection extends Error {}

/** 版本切换、旧事件结束、地址撤下和标签变更必须一起提交，避免中途公开新地址。 */
async function mutateTargets(
  condition: SQL,
  changes: TargetUpdate | "delete",
  close: TargetAlertKind[],
  edit?: { count: number; tagIds: number[]; expectedTagNames?: string[]; hideAddress?: boolean },
  selection?: Selection,
) {
  await dbReady;
  const now = Math.floor(Date.now() / 1000);
  const tagIds = edit?.tagIds;
  const findTags = (tx: Pick<typeof db, "select">) => tagIds?.length
    ? tagsForWrite(tx, inArray(schema.tags.id, tagIds))
    : null;
  // 先锁定标签，再按 ID 顺序核对本次选择的全部目标。启用操作中无需更新的目标也参与核对。
  function selectedRows(tx: Pick<typeof db, "select">) {
    if (!selection) return null;
    const selected = inArray(targets.id, [...selection.keys()]);
    return tx.select({ id: targets.id, revision: targets.settingsRevision }).from(targets)
      .where(sqlite ? selected : sql`${selected} ORDER BY ${targets.id} FOR UPDATE`);
  }
  function update(tx: Writer, found: { id: number; name: string }[], rows: { id: number; revision: number }[]) {
    if (selection && (rows.length !== selection.size || rows.some((r) => selection.get(r.id) !== r.revision))) {
      throw new StaleSelection();
    }
    if (changes === "delete") return tx.delete(targets).where(condition).returning({ id: targets.id });
    if (edit) checkTagSelection(found, edit.tagIds, edit.expectedTagNames);
    if (tagIds && found.length !== tagIds.length) throw new TargetsChanged();
    const tagFields = tagIds ? {
      tagId: tagIds[0] ?? null,
      groupName: found.find((tag) => tag.id === tagIds[0])?.name ?? "",
    } : {};
    return tx.update(targets).set({
      ...changes, ...tagFields, settingsRevision: sql`${targets.settingsRevision} + 1`,
    }).where(condition).returning({ id: targets.id });
  }
  function related(tx: Writer, rows: { id: number }[]) {
    const writes: (PromiseLike<unknown> & { run(): unknown })[] = [];
    if (edit && rows.length !== edit.count) throw new TargetsChanged();
    if (!rows.length) return writes;
    const ids = rows.map((r) => r.id);
    if (close.length) {
      writes.push(tx.update(incidents).set({ resolvedAt: now }).where(and(
        inArray(incidents.targetId, ids),
        inArray(incidents.kind, close),
        isNull(incidents.resolvedAt),
      )));
    }
    if (edit) {
      const { tagIds, hideAddress } = edit;
      if (hideAddress) {
        writes.push(tx.update(showTargets).set({ showAddress: false }).where(inArray(showTargets.targetId, ids)));
      }
      writes.push(tx.delete(targetTags).where(inArray(targetTags.targetId, ids)));
      if (tagIds.length) {
        writes.push(tx.insert(targetTags).values(ids.flatMap((targetId) => tagIds.map((tagId) => ({ targetId, tagId })))));
      }
    }
    return writes;
  }
  // better-sqlite3 事务回调必须同步完成，postgres-js 则需逐条 await。
  try {
    if (sqlite) {
      return db.transaction((tx) => {
        const rows = update(tx, findTags(tx)?.all() ?? [], selectedRows(tx)?.all() ?? []).all();
        for (const statement of related(tx, rows)) statement.run();
        return rows.length;
      }, { behavior: "immediate" });
    }
    return await db.transaction(async (tx) => {
      const rows = await update(tx, (await findTags(tx)) ?? [], (await selectedRows(tx)) ?? []);
      for (const statement of related(tx, rows)) await statement;
      return rows.length;
    });
  } catch (error) {
    if (error instanceof TargetsChanged) return 0;
    throw error;
  }
}

export async function deleteTargets(ids: number[], selection?: Selection) {
  return mutateTargets(inArray(targets.id, ids), "delete", [], undefined, selection);
}

export async function replaceTargetTags(ids: number[], tagIds: number[], selection?: Selection, expectedTagNames?: string[]) {
  return mutateTargets(inArray(targets.id, ids), {}, [], { count: ids.length, tagIds, expectedTagNames }, selection);
}

export async function saveTargetSettings(before: Target, after: TargetInput) {
  const { tagIds, expectedTagNames, ...fields } = after;
  const changed = changedChecks(before, after);
  const condition = and(
    eq(targets.id, before.id),
    eq(targets.settingsRevision, before.settingsRevision),
  )!;
  const count = await mutateTargets(condition, {
    ...fields,
    probeRevision: before.probeRevision + Number(changed.includes("down")),
    sslRevision: before.sslRevision + Number(changed.includes("ssl")),
    gfwRevision: before.gfwRevision + Number(changed.includes("gfw")),
  }, !after.enabled ? ALL_CHECKS : changed, {
    count: 1, tagIds, expectedTagNames, hideAddress: before.host !== after.host,
  });
  return count === 1;
}

export async function setTargetsEnabled(ids: number[], enabled: boolean, selection?: Selection) {
  const selected = inArray(targets.id, ids);
  if (!enabled) return mutateTargets(selected, { enabled: false }, ALL_CHECKS, undefined, selection);
  // 对已启用目标重复执行启用时，保留现有结果和事件。
  return mutateTargets(and(selected, eq(targets.enabled, false))!, {
    enabled: true,
    probeRevision: sql`${targets.probeRevision} + 1`,
    sslRevision: sql`${targets.sslRevision} + 1`,
    gfwRevision: sql`${targets.gfwRevision} + 1`,
  }, ALL_CHECKS, undefined, selection);
}
