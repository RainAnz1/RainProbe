import { and, asc, eq, gt, gte, isNotNull, lte, sql, type SQL } from "drizzle-orm";
import { adminTokenConfigured, authEnabled } from "@/lib/admin-session";
import { db, schema } from "@/lib/db";
import { readProbeSettings } from "@/lib/probe-settings";
import { hasOpenIncident, latestLocalProbeId, LOCAL_PROBE_NODE_ID, probeSnapshot } from "@/lib/queries";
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

  const { targets, showTargets } = schema;
  const published = await db.select({
    id: targets.id,
    alias: showTargets.alias,
    groupId: showTargets.groupId,
    address: settings.showAddresses
      ? sql<string | null>`case when ${showTargets.showAddress} then ${targets.host} else null end`
      : sql<null>`null`,
    threshold: targets.recoveryThreshold,
    revision: targets.probeRevision,
    latest: { ts: probes.ts, ok: probes.ok, retryCount: probes.retryCount },
    latencyMs: settings.showLatency ? probes.latencyMs : sql<null>`null`,
    hasOpenDownIncident: hasOpenIncident("down"),
  }).from(showTargets)
    .innerJoin(targets, eq(targets.id, showTargets.targetId))
    .leftJoin(probes, eq(probes.id, latestLocalProbeId(now)))
    .where(and(eq(targets.enabled, true), eq(showTargets.published, true), gt(showTargets.alias, "")))
    .orderBy(asc(showTargets.alias), asc(targets.id));

  const firstDay = Math.floor((now + BEIJING) / DAY) - 29;
  const firstDayTs = firstDay * DAY - BEIJING;
  const { intervalMinutes } = readProbeSettings();
  const groups = new Map(settings.groups.map((group, index) => [group.id, { name: group.name, index }]));
  const services = await Promise.all(published.map(async (row) => {
    const { id, alias, groupId, address, threshold, revision, latest, latencyMs, hasOpenDownIncident } = row;
    // 两类历史统计必须与本次读取的公开目标版本一致，不能提前展示刚换地址的样本。
    const history = and(
      eq(probes.targetId, id), eq(probes.nodeId, LOCAL_PROBE_NODE_ID), lte(probes.revision, revision),
      gte(probes.ts, firstDayTs), lte(probes.ts, now),
    )!;
    const [days, latency] = await Promise.all([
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
    const group = groupId === null ? undefined : groups.get(groupId);
    // 公开页只展示当前状态。未关闭的连接事件遇到首试成功即为恢复确认中，无需计算连续次数。
    const { monitoringStatus: status } = probeSnapshot(latest ? [latest] : [], {
      recoveryThreshold: threshold, hasOpenDownIncident, now, intervalMinutes,
    });
    return {
      order: group?.index ?? groups.size,
      service: {
        alias,
        group: group?.name ?? null,
        address,
        last: latest?.ts ?? null,
        status,
        uptime: total ? (good / total) * 100 : null,
        firstDayTs,
        days: Array.from({ length: 30 }, (_, index) => {
          const daily = samples.get(firstDay + index);
          return daily ? Number(daily.good) / Number(daily.total) : null;
        }),
        lastLatency: status !== "stale" && latest?.ok ? latencyMs : null,
        latencyDays: latency && Array.from({ length: 30 }, (_, index) => latency.get(firstDay + index) ?? null),
      },
    };
  }));
  return services.sort((a, b) => a.order - b.order).map(({ service }) => service);
}

export type PublicService = NonNullable<Awaited<ReturnType<typeof publicServices>>>[number];
