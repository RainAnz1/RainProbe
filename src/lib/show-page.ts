import { and, asc, desc, eq, gt, gte, isNotNull, isNull, lte, sql, type SQL } from "drizzle-orm";
import { adminTokenConfigured, authEnabled } from "@/lib/admin-session";
import { db, schema } from "@/lib/db";
import { readProbeSettings } from "@/lib/probe-settings";
import { LOCAL_PROBE_NODE_ID, probeSnapshot } from "@/lib/queries";
import { readShowSettings } from "@/lib/show-settings";

const DAY = 86_400;
const BEIJING = 8 * 3600;
const probes = schema.probeResults;
const dateKey = sql<number>`cast((${probes.ts} + 28800) / 86400 as integer)`;

type LatencyDay = { average: number; p95: number; hours: (number | null)[] };

async function dailyLatency(history: SQL) {
  const hourKey = sql<number>`cast(((${probes.ts} + 28800) % 86400) / 3600 as integer)`;
  const samples = db.$with("public_latency_samples").as(
    db.select({
      day: dateKey.as("day"),
      hour: hourKey.as("hour"),
      latency: probes.latencyMs,
      rank: sql<number>`row_number() over (partition by ${dateKey} order by ${probes.latencyMs})`.as("sample_rank"),
      dayCount: sql<number>`count(*) over (partition by ${dateKey})`.as("day_count"),
    }).from(probes).where(and(history, eq(probes.ok, true), isNotNull(probes.latencyMs))),
  );
  const hours = await db.with(samples).select({
    day: samples.day,
    hour: samples.hour,
    total: sql<number>`count(*)`,
    sum: sql<number>`sum(${samples.latency})`,
    // 整数除法计算 ceil(0.95 * 样本数)，取当日排序后的对应样本。
    p95: sql<number | null>`max(case when ${samples.rank} = (95 * ${samples.dayCount} + 99) / 100 then ${samples.latency} end)`,
  }).from(samples).groupBy(sql`${samples.day}`, sql`${samples.hour}`);

  const days = new Map<number, { sum: number; total: number; p95: number; hours: LatencyDay["hours"] }>();
  for (const hour of hours) {
    const dayKey = Number(hour.day);
    const day = days.get(dayKey) ?? { sum: 0, total: 0, p95: 0, hours: Array<number | null>(24).fill(null) };
    day.sum += Number(hour.sum);
    day.total += Number(hour.total);
    if (hour.p95 !== null) day.p95 = Number(hour.p95);
    day.hours[hour.hour] = Math.round(Number(hour.sum) / Number(hour.total));
    days.set(dayKey, day);
  }
  return new Map([...days].map(([day, data]) => [
    day, { average: Math.round(data.sum / data.total), p95: data.p95, hours: data.hours },
  ]));
}

export async function publicServices(now = Math.floor(Date.now() / 1000)) {
  if (!authEnabled() || !adminTokenConfigured()) return null;
  const settings = await readShowSettings();
  if (!settings.enabled) return null;

  const { targets, showTargets, incidents } = schema;
  const published = await db.select({
    id: targets.id,
    alias: showTargets.alias,
    groupId: showTargets.groupId,
    address: settings.showAddresses
      ? sql<string | null>`case when ${showTargets.showAddress} then ${targets.host} else null end`
      : sql<null>`null`,
    threshold: targets.recoveryThreshold,
    revision: targets.probeRevision,
  }).from(showTargets)
    .innerJoin(targets, eq(targets.id, showTargets.targetId))
    .where(and(eq(targets.enabled, true), eq(showTargets.published, true), gt(showTargets.alias, "")))
    .orderBy(asc(showTargets.alias), asc(targets.id));

  const firstDay = Math.floor((now + BEIJING) / DAY) - 29;
  const firstDayTs = firstDay * DAY - BEIJING;
  const { intervalMinutes } = readProbeSettings();
  const groups = new Map(settings.groups.map((group, index) => [group.id, { name: group.name, index }]));
  const services = await Promise.all(published.map(async ({ id, alias, groupId, address, threshold, revision }) => {
    const filter = and(eq(probes.targetId, id), eq(probes.nodeId, LOCAL_PROBE_NODE_ID), lte(probes.ts, now));
    // 两类历史统计必须与本次读取的公开目标版本一致，不能提前展示刚换地址的样本。
    const history = and(filter, gte(probes.ts, firstDayTs), lte(probes.revision, revision))!;
    const [recent, open, days, latency] = await Promise.all([
      db.select({
        ts: probes.ts, ok: probes.ok, retryCount: probes.retryCount,
        latencyMs: settings.showLatency ? probes.latencyMs : sql<null>`null`,
      }).from(probes).where(and(filter, eq(probes.revision, revision)))
        .orderBy(desc(probes.ts), desc(probes.id)).limit(threshold),
      db.select({ id: incidents.id }).from(incidents)
        .where(and(eq(incidents.targetId, id), eq(incidents.kind, "down"), isNull(incidents.resolvedAt))).limit(1),
      db.select({
        day: dateKey,
        total: sql<number>`count(*)`,
        good: sql<number>`sum(case when ${probes.ok} then 1 else 0 end)`,
      }).from(probes).where(history).groupBy(dateKey),
      settings.showLatency ? dailyLatency(history) : null,
    ]);
    const samples = new Map(days.map((day) => [Number(day.day), day]));
    const total = days.reduce((sum, day) => sum + Number(day.total), 0);
    const good = days.reduce((sum, day) => sum + Number(day.good), 0);
    const last = recent[0]?.ts ?? null;
    const group = groupId === null ? undefined : groups.get(groupId);
    const { monitoringStatus: status } = probeSnapshot(recent, {
      recoveryThreshold: threshold,
      hasOpenDownIncident: open.length > 0,
      now,
      intervalMinutes,
    });
    return {
      order: group?.index ?? groups.size,
      service: {
        alias,
        group: group?.name ?? null,
        address,
        last,
        status,
        uptime: total ? (good / total) * 100 : null,
        firstDayTs,
        days: Array.from({ length: 30 }, (_, index) => {
          const daily = samples.get(firstDay + index);
          return daily ? Number(daily.good) / Number(daily.total) : null;
        }),
        lastLatency: status !== "stale" && recent[0]?.ok ? recent[0].latencyMs : null,
        latencyDays: latency && Array.from({ length: 30 }, (_, index) => latency.get(firstDay + index) ?? null),
      },
    };
  }));
  return services.sort((a, b) => a.order - b.order).map(({ service }) => service);
}

export type PublicService = NonNullable<Awaited<ReturnType<typeof publicServices>>>[number];
