import { eq } from "drizzle-orm";
import { db, dbReady, schema } from "@/lib/db";

export type ShowGroup = { id: string; name: string };
export type ShowTargetDisplay = Omit<typeof schema.showTargets.$inferSelect, "targetId">;

export function isShowGroupId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
}

/** null 表示首次配置。已有记录即使未发布或别名为空，也要校验原开关。 */
export function isExpectedDisplay(value: unknown): value is ShowTargetDisplay | null {
  if (value === null) return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return typeof row.alias === "string" && row.alias.length <= 64
    && typeof row.published === "boolean" && typeof row.showAddress === "boolean"
    && (row.groupId === null || isShowGroupId(row.groupId));
}

export function parseShowGroups(value: unknown): ShowGroup[] | null {
  if (!Array.isArray(value) || value.length > 64) return null;
  const groups: ShowGroup[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const group of value) {
    if (!group || !isShowGroupId(group.id) || typeof group.name !== "string") return null;
    const name = group.name.trim();
    const key = name.toLowerCase();
    if (!name || name.length > 64 || ids.has(group.id) || names.has(key)) return null;
    ids.add(group.id);
    names.add(key);
    groups.push({ id: group.id, name });
  }
  return groups;
}

export async function readShowSettings() {
  await dbReady;
  const [row] = await db.select().from(schema.showSettings).where(eq(schema.showSettings.id, 1));
  return {
    enabled: row?.enabled ?? false,
    showAddresses: row?.showAddresses ?? false,
    showLatency: row?.showLatency ?? true,
    groups: parseShowGroups(JSON.parse(row?.groupsJson ?? "[]")) ?? [],
  };
}
