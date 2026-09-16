import { and, desc, eq, gt, isNull, lte, or } from "drizzle-orm";
import {
  ANNOUNCEMENT_SEVERITIES,
  type AnnouncementSeverity,
} from "@/lib/announcement-severity";
import { db, schema } from "@/lib/db";

export {
  ANNOUNCEMENT_SEVERITIES,
  ANNOUNCEMENT_SEVERITY_LABEL,
  type AnnouncementSeverity,
} from "@/lib/announcement-severity";

export interface AnnouncementInput {
  title: string;
  body: string;
  severity: AnnouncementSeverity;
  startsAt: number;
  endsAt: number | null;
  published: boolean;
}

/** 与 validate.ts 的时间上限一致：2100-01-01，避免毫秒/秒单位写错时静默入库。 */
const MAX_TIMESTAMP = 4_102_444_800;

export function validateAnnouncementInput(
  body: unknown,
  now = Math.floor(Date.now() / 1000),
): { ok: true; value: AnnouncementInput } | { ok: false; error: string } {
  if (body === null || typeof body !== "object") {
    return { ok: false, error: "请求体必须是 JSON 对象" };
  }
  const b = body as Record<string, unknown>;

  const title = typeof b.title === "string" ? b.title.trim() : "";
  if (title.length < 1 || title.length > 80) {
    return { ok: false, error: "标题必填，且不超过 80 个字符" };
  }

  const text = typeof b.body === "string" ? b.body.trim() : "";
  if (text.length > 2000) {
    return { ok: false, error: "正文不超过 2000 个字符" };
  }

  const severityRaw = typeof b.severity === "string" ? b.severity : "info";
  if (!(ANNOUNCEMENT_SEVERITIES as readonly string[]).includes(severityRaw)) {
    return { ok: false, error: "公告类型只能是 info / maintenance / incident" };
  }

  const timestamp = (value: unknown): number | null =>
    value === undefined || value === null || value === "" ? null : Number(value);
  const validTimestamp = (value: number | null) =>
    value === null || (Number.isInteger(value) && value >= 0 && value <= MAX_TIMESTAMP);

  const startsAt = timestamp(b.startsAt) ?? now;
  const endsAt = timestamp(b.endsAt);
  if (!validTimestamp(startsAt) || !validTimestamp(endsAt)) {
    return { ok: false, error: "生效时间无效" };
  }
  if (endsAt !== null && endsAt <= startsAt) {
    return { ok: false, error: "结束时间必须晚于生效时间" };
  }

  return {
    ok: true,
    value: {
      title,
      body: text,
      severity: severityRaw as AnnouncementSeverity,
      startsAt,
      endsAt,
      published: b.published === undefined ? true : b.published === true || b.published === "true",
    },
  };
}

/** 公告在给定时刻是否应该对外展示。未发布、尚未生效或已过期都不展示。 */
export function isAnnouncementActive(
  announcement: { published: boolean; startsAt: number; endsAt: number | null },
  now: number,
): boolean {
  if (!announcement.published) return false;
  if (announcement.startsAt > now) return false;
  return announcement.endsAt === null || announcement.endsAt > now;
}

export type Announcement = typeof schema.announcements.$inferSelect;

/** 管理端列表：包含草稿和已过期公告，按生效时间倒序。 */
export async function listAnnouncements(limit = 100): Promise<Announcement[]> {
  return db
    .select()
    .from(schema.announcements)
    .orderBy(desc(schema.announcements.startsAt), desc(schema.announcements.id))
    .limit(limit);
}

/** 公开状态页使用：只返回当前生效的公告，故障优先、其次维护。 */
export async function getActiveAnnouncements(now = Math.floor(Date.now() / 1000)): Promise<Announcement[]> {
  const rows: Announcement[] = await db
    .select()
    .from(schema.announcements)
    .where(
      and(
        eq(schema.announcements.published, true),
        lte(schema.announcements.startsAt, now),
        or(isNull(schema.announcements.endsAt), gt(schema.announcements.endsAt, now)),
      ),
    );
  const rank: Record<AnnouncementSeverity, number> = { incident: 0, maintenance: 1, info: 2 };
  return rows.sort((a, b) => rank[a.severity] - rank[b.severity] || b.startsAt - a.startsAt);
}
