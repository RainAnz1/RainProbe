import { and, asc, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { adminTokenConfigured, authEnabled } from "@/lib/admin-session";
import { db, dbReady, schema } from "@/lib/db";
import { LOCAL_PROBE_NODE_ID, statusFromRecentProbes } from "@/lib/queries";
import { readProbeSettings } from "@/lib/probe-settings";

const DAY = 86_400;
const BEIJING = 8 * 3600;

export async function savedShowEnabled() {
  await dbReady;
  const [settings] = await db.select().from(schema.showSettings).where(eq(schema.showSettings.id, 1));
  return settings?.enabled === true;
}

export async function publicServices(now = Math.floor(Date.now() / 1000)) {
  if (!authEnabled() || !adminTokenConfigured() || !(await savedShowEnabled())) return null;
  const { targets, showTargets, probeResults: probes, incidents } = schema;
  const published = await db
    .select({ id: targets.id, alias: showTargets.alias, threshold: targets.recoveryThreshold })
    .from(showTargets)
    .innerJoin(targets, eq(targets.id, showTargets.targetId))
    .where(eq(targets.enabled, true))
    .orderBy(asc(showTargets.alias), asc(targets.id));
  const today = Math.floor((now + BEIJING) / DAY);
  const firstDay = today - 29;
  // 连续三个探测周期没有新样本时，停止对外展示上一次的正常状态。
  const staleAfter = readProbeSettings().intervalMinutes * 60 * 3;
  return Promise.all(
    published.map(async ({ id, alias, threshold }) => {
      const filter = and(eq(probes.targetId, id), eq(probes.nodeId, LOCAL_PROBE_NODE_ID));
      const dateKey = sql<number>`cast((${probes.ts} + 28800) / 86400 as integer)`;
      const [recent, open, days] = await Promise.all([
        db
          .select({ ts: probes.ts, ok: probes.ok, retryCount: probes.retryCount })
          .from(probes)
          .where(filter)
          .orderBy(desc(probes.ts), desc(probes.id))
          .limit(threshold),
        db
          .select({ id: incidents.id })
          .from(incidents)
          .where(and(eq(incidents.targetId, id), eq(incidents.kind, "down"), isNull(incidents.resolvedAt)))
          .limit(1),
        db
          .select({
            day: dateKey,
            total: sql<number>`count(*)`,
            good: sql<number>`sum(case when ${probes.ok} then 1 else 0 end)`,
          })
          .from(probes)
          .where(and(filter, gte(probes.ts, firstDay * DAY - BEIJING)))
          .groupBy(dateKey),
      ]);
      const samples = new Map(days.map((d) => [Number(d.day), d]));
      const total = days.reduce((sum, d) => sum + Number(d.total), 0);
      const good = days.reduce((sum, d) => sum + Number(d.good), 0);
      const last = recent[0]?.ts ?? null;
      return {
        alias,
        last,
        status:
          last !== null && now - last > staleAfter
            ? ("stale" as const)
            : statusFromRecentProbes(recent, threshold, open.length > 0),
        uptime: total ? (good / total) * 100 : null,
        days: Array.from({ length: 30 }, (_, n) => {
          const d = samples.get(firstDay + n);
          return d ? Number(d.good) / Number(d.total) : null;
        }),
      };
    }),
  );
}
