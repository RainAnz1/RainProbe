import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { db, dbType, schema } from "@/lib/db";
import {
  getActiveAnnouncements,
  type Announcement,
  type AnnouncementSeverity,
} from "@/lib/announcements";
import { DOWN_THRESHOLD, statusFromRecentProbes, type TargetStatus } from "@/lib/queries";

export const STATUS_PAGE_DAYS = 30;

const DAY_OFFSET_SECONDS = 8 * 3600;

export function dayKey(tsSec: number): string {
  return new Date((tsSec + DAY_OFFSET_SECONDS) * 1000).toISOString().slice(0, 10);
}

export interface DayBucket {
  date: string;
  okCount: number;
  total: number;
  uptime: number | null;
}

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
  name: string;
  status: TargetStatus;
  uptime: number | null;
  days: DayBucket[];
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
    enabled: process.env.STATUS_PAGE_ENABLED !== "false",
    title: process.env.STATUS_PAGE_TITLE?.trim() || "服务状态",
    description: process.env.STATUS_PAGE_DESCRIPTION?.trim() || "",
  };
}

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

export async function getStatusPageData(now = Math.floor(Date.now() / 1000)): Promise<StatusPageData> {
  const windowStart = now - STATUS_PAGE_DAYS * 86_400;
  const targets = await db
    .select()
    .from(schema.targets)
    .where(and(eq(schema.targets.publicEnabled, true), eq(schema.targets.enabled, true)))
    .orderBy(schema.targets.groupName, schema.targets.name);

  const entries: StatusPageEntry[] = [];
  for (const target of targets) {
    const recent = await db
      .select({ ok: schema.probeResults.ok })
      .from(schema.probeResults)
      .where(eq(schema.probeResults.targetId, target.id))
      .orderBy(desc(schema.probeResults.ts))
      .limit(Math.max(DOWN_THRESHOLD, target.recoveryThreshold));

    const openIncident = await db
      .select({ startedAt: schema.incidents.startedAt, kind: schema.incidents.kind })
      .from(schema.incidents)
      .where(
        and(eq(schema.incidents.targetId, target.id), isNull(schema.incidents.resolvedAt)),
      )
      .orderBy(schema.incidents.startedAt);
    const hasOpenDownIncident = openIncident.some((incident) => incident.kind === "down");

    // SQLite: date(ts, 'unixepoch', '+8 hours') → 'YYYY-MM-DD'
    // PG:     to_char(to_timestamp(ts + 28800), 'YYYY-MM-DD')
    const dayExpr = dbType === "postgres"
      ? sql<string>`to_char(to_timestamp(${schema.probeResults.ts} + 28800), 'YYYY-MM-DD')`
      : sql<string>`date(${schema.probeResults.ts}, 'unixepoch', '+8 hours')`;
    const daily = await db
      .select({
        date: dayExpr,
        okCount: sql<number>`sum(CASE WHEN ${schema.probeResults.ok} THEN 1 ELSE 0 END)`,
        total: sql<number>`count(*)`,
      })
      .from(schema.probeResults)
      .where(
        and(
          eq(schema.probeResults.targetId, target.id),
          gte(schema.probeResults.ts, windowStart),
        ),
      )
      .groupBy(dayExpr);

    const days = fillDailySeries(daily, STATUS_PAGE_DAYS, now);
    const totals = days.reduce(
      (acc, day) => ({ ok: acc.ok + day.okCount, total: acc.total + day.total }),
      { ok: 0, total: 0 },
    );

    entries.push({
      id: target.id,
      name: target.publicName.trim() || target.name,
      status: statusFromRecentProbes(recent, target.recoveryThreshold, hasOpenDownIncident),
      uptime: totals.total > 0 ? Math.round((totals.ok / totals.total) * 1000) / 10 : null,
      days,
      openSince: openIncident[0]?.startedAt ?? null,
    });
  }

  return {
    generatedAt: now,
    overall: overallStatusOf(entries.map((entry) => entry.status)),
    windowDays: STATUS_PAGE_DAYS,
    entries,
    announcements: (await getActiveAnnouncements(now)).map(publicAnnouncement),
  };
}

// ---------------------------------------------------------------------------
// SLA Report
// ---------------------------------------------------------------------------

export type SlaReportPeriod = "7d" | "30d" | "90d";

const PERIOD_DAYS: Record<SlaReportPeriod, number> = { "7d": 7, "30d": 30, "90d": 90 };

export interface SlaReportEntry {
  id: number;
  name: string;
  uptimePct: number | null;
  incidentCount: number;
  totalDowntimeMin: number;
  mttrMin: number | null;
}

export interface SlaReport {
  generatedAt: number;
  period: SlaReportPeriod;
  periodStart: number;
  entries: SlaReportEntry[];
}

export async function getStatusPageReport(
  period: SlaReportPeriod = "30d",
  now = Math.floor(Date.now() / 1000),
): Promise<SlaReport> {
  const days = PERIOD_DAYS[period];
  const periodStart = now - days * 86_400;

  const targets = await db
    .select()
    .from(schema.targets)
    .where(and(eq(schema.targets.publicEnabled, true), eq(schema.targets.enabled, true)))
    .orderBy(schema.targets.groupName, schema.targets.name);

  const entries: SlaReportEntry[] = [];
  for (const target of targets) {
    const [probeAgg] = await db
      .select({
        okCount: sql<number>`sum(CASE WHEN ${schema.probeResults.ok} THEN 1 ELSE 0 END)`,
        total: sql<number>`count(*)`,
      })
      .from(schema.probeResults)
      .where(
        and(
          eq(schema.probeResults.targetId, target.id),
          gte(schema.probeResults.ts, periodStart),
        ),
      )
      .limit(1);

    const total = probeAgg?.total ?? 0;
    const okCount = probeAgg?.okCount ?? 0;
    const uptimePct = total > 0 ? Math.round((okCount / total) * 10000) / 100 : null;

    const downIncidents = await db
      .select({
        startedAt: schema.incidents.startedAt,
        resolvedAt: schema.incidents.resolvedAt,
      })
      .from(schema.incidents)
      .where(
        and(
          eq(schema.incidents.targetId, target.id),
          eq(schema.incidents.kind, "down"),
          gte(schema.incidents.startedAt, periodStart),
        ),
      );

    const incidentCount = downIncidents.length;
    let totalDowntimeSec = 0;
    let resolvedCount = 0;
    let resolvedDowntimeSec = 0;

    for (const inc of downIncidents) {
      const end = inc.resolvedAt ?? now;
      const duration = Math.max(0, end - inc.startedAt);
      totalDowntimeSec += duration;
      if (inc.resolvedAt !== null) {
        resolvedCount++;
        resolvedDowntimeSec += duration;
      }
    }

    entries.push({
      id: target.id,
      name: target.publicName.trim() || target.name,
      uptimePct,
      incidentCount,
      totalDowntimeMin: Math.round(totalDowntimeSec / 60),
      mttrMin: resolvedCount > 0 ? Math.round(resolvedDowntimeSec / resolvedCount / 60) : null,
    });
  }

  return {
    generatedAt: now,
    period,
    periodStart,
    entries,
  };
}
