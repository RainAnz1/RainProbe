import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import {
  getActiveAnnouncements,
  type Announcement,
  type AnnouncementSeverity,
} from "@/lib/announcements";
import { DOWN_THRESHOLD, statusFromRecentProbes, type TargetStatus } from "@/lib/queries";

/** 公开状态页展示的历史天数；与探测原始数据 30 天的保留策略一致。 */
export const STATUS_PAGE_DAYS = 30;

/**
 * 日期分桶固定按 UTC+8 计算，与页面其余时间显示一致。
 *
 * SQLite 侧使用 `date(ts, 'unixepoch', '+8 hours')`，这里用同样的偏移量生成键，
 * 保证两边结果逐字符相同，也不依赖运行环境的本地时区。
 */
const DAY_OFFSET_SECONDS = 8 * 3600;

export function dayKey(tsSec: number): string {
  return new Date((tsSec + DAY_OFFSET_SECONDS) * 1000).toISOString().slice(0, 10);
}

export interface DayBucket {
  /** YYYY-MM-DD（UTC+8） */
  date: string;
  okCount: number;
  total: number;
  /** 百分比，保留一位小数；当天没有探测数据时为 null。 */
  uptime: number | null;
}

/**
 * 把按天聚合的探测计数补齐成连续的 N 天序列，缺失的日期保留为空档。
 *
 * 状态页必须显示完整的日历条，不能因为某天没有数据就把条目挤在一起，
 * 否则读者会误以为那天是正常的。
 */
export function fillDailySeries(
  rows: Array<{ date: string; okCount: number; total: number }>,
  days: number,
  nowSec: number,
): DayBucket[] {
  const byDate = new Map(rows.map((row) => [row.date, row]));
  const series: DayBucket[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = dayKey(nowSec - offset * 86_400);
    const row = byDate.get(date);
    const total = row?.total ?? 0;
    series.push({
      date,
      okCount: row?.okCount ?? 0,
      total,
      uptime: total > 0 ? Math.round(((row?.okCount ?? 0) / total) * 1000) / 10 : null,
    });
  }
  return series;
}

export type BarTone = "ok" | "partial" | "bad" | "empty";

/**
 * 单日可用率的颜色分档。
 *
 * 99.9% 以上视为完全正常；低于 95% 视为当天有明显故障，中间为部分降级。
 * 没有数据的一天是 `empty`，不能伪装成正常。
 */
export function barToneOf(day: DayBucket): BarTone {
  if (day.uptime === null) return "empty";
  if (day.uptime >= 99.9) return "ok";
  if (day.uptime >= 95) return "partial";
  return "bad";
}

export type OverallStatus = "operational" | "degraded" | "major_outage" | "unknown";
export const OVERALL_STATUS_LABEL: Record<OverallStatus, string> = {
  operational: "所有服务运行正常",
  degraded: "部分服务异常",
  major_outage: "服务大范围中断",
  unknown: "暂无监控数据",
};

/**
 * 由各目标状态汇总整体状态。
 *
 * `pending` 不参与判断：刚创建还没有探测结果的目标既不能算正常，也不该拉低整体状态。
 */
export function overallStatusOf(statuses: TargetStatus[]): OverallStatus {
  const known = statuses.filter((status) => status !== "pending");
  if (known.length === 0) return "unknown";
  const down = known.filter((status) => status === "down").length;
  if (down === known.length) return "major_outage";
  if (down > 0 || known.some((status) => status === "degraded")) return "degraded";
  return "operational";
}

export interface StatusPageEntry {
  id: number;
  /** 对外名称，已应用 public_name 覆盖。 */
  name: string;
  status: TargetStatus;
  /** 最近 STATUS_PAGE_DAYS 天的可用率；没有数据时为 null。 */
  uptime: number | null;
  days: DayBucket[];
  /** 当前进行中的故障开始时间；没有则为 null。不暴露故障详情文本。 */
  openSince: number | null;
}

export interface StatusPageData {
  generatedAt: number;
  overall: OverallStatus;
  windowDays: number;
  entries: StatusPageEntry[];
  announcements: Array<{
    id: number;
    title: string;
    body: string;
    severity: AnnouncementSeverity;
    startsAt: number;
    endsAt: number | null;
  }>;
}

export interface StatusPageConfig {
  enabled: boolean;
  title: string;
  description: string;
}

export function getStatusPageConfig(): StatusPageConfig {
  return {
    // 状态页只展示显式公开的目标，因此默认开启；需要彻底隐藏时设为 false。
    enabled: process.env.STATUS_PAGE_ENABLED !== "false",
    title: process.env.STATUS_PAGE_TITLE?.trim() || "服务状态",
    description: process.env.STATUS_PAGE_DESCRIPTION?.trim() || "",
  };
}

/** 公告对外只暴露展示所需字段，不返回草稿状态和内部时间戳。 */
function publicAnnouncement(announcement: Announcement) {
  return {
    id: announcement.id,
    title: announcement.title,
    body: announcement.body,
    severity: announcement.severity,
    startsAt: announcement.startsAt,
    endsAt: announcement.endsAt,
  };
}

/**
 * 汇总公开状态页数据。
 *
 * 返回值绝不能包含 host、port、证书指纹或探测错误原文：状态页面向组织外访问者，
 * 只回答“能不能用”，不回答“部署在哪里、为什么坏了”。
 */
export function getStatusPageData(now = Math.floor(Date.now() / 1000)): StatusPageData {
  const windowStart = now - STATUS_PAGE_DAYS * 86_400;
  const targets = db
    .select()
    .from(schema.targets)
    .where(and(eq(schema.targets.publicEnabled, true), eq(schema.targets.enabled, true)))
    .orderBy(schema.targets.groupName, schema.targets.name)
    .all();

  const entries = targets.map((target): StatusPageEntry => {
    const recent = db
      .select({ ok: schema.probeResults.ok })
      .from(schema.probeResults)
      .where(eq(schema.probeResults.targetId, target.id))
      .orderBy(desc(schema.probeResults.ts))
      .limit(Math.max(DOWN_THRESHOLD, target.recoveryThreshold))
      .all();

    const openIncident = db
      .select({ startedAt: schema.incidents.startedAt, kind: schema.incidents.kind })
      .from(schema.incidents)
      .where(
        and(eq(schema.incidents.targetId, target.id), isNull(schema.incidents.resolvedAt)),
      )
      .orderBy(schema.incidents.startedAt)
      .all();
    const hasOpenDownIncident = openIncident.some((incident) => incident.kind === "down");

    // 按天聚合交给 SQLite，避免把 30 天的原始探测点全部读进内存。
    const dayExpr = sql<string>`date(${schema.probeResults.ts}, 'unixepoch', '+8 hours')`;
    const daily = db
      .select({
        date: dayExpr,
        okCount: sql<number>`sum(${schema.probeResults.ok})`,
        total: sql<number>`count(*)`,
      })
      .from(schema.probeResults)
      .where(
        and(
          eq(schema.probeResults.targetId, target.id),
          gte(schema.probeResults.ts, windowStart),
        ),
      )
      .groupBy(dayExpr)
      .all();

    const days = fillDailySeries(daily, STATUS_PAGE_DAYS, now);
    const totals = days.reduce(
      (acc, day) => ({ ok: acc.ok + day.okCount, total: acc.total + day.total }),
      { ok: 0, total: 0 },
    );

    return {
      id: target.id,
      name: target.publicName.trim() || target.name,
      status: statusFromRecentProbes(recent, target.recoveryThreshold, hasOpenDownIncident),
      uptime: totals.total > 0 ? Math.round((totals.ok / totals.total) * 1000) / 10 : null,
      days,
      openSince: openIncident[0]?.startedAt ?? null,
    };
  });

  return {
    generatedAt: now,
    overall: overallStatusOf(entries.map((entry) => entry.status)),
    windowDays: STATUS_PAGE_DAYS,
    entries,
    announcements: getActiveAnnouncements(now).map(publicAnnouncement),
  };
}
