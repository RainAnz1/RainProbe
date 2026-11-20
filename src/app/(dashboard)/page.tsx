import { AutoRefresh } from "@/components/AutoRefresh";
import { TargetTable } from "@/components/TargetTable";
import { Badge, StatCard } from "@/components/ui";
import { formatDuration } from "@/lib/format";
import { getWorkerHealth } from "@/lib/health";
import { getTargetsWithStatus, summarize } from "@/lib/queries";
import { readProbeSettings } from "@/lib/probe-settings";
import { getTagsWithCount } from "@/lib/tags";

export const dynamic = "force-dynamic";

export default async function OverviewPage() {
  const rows = await getTargetsWithStatus();
  const s = summarize(rows);
  const worker = await getWorkerHealth();
  const tags = await getTagsWithCount();

  return (
    <div className="space-y-6">
      <AutoRefresh seconds={60} />

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-900/50 px-4 py-3 text-sm">
        <span className="text-zinc-400">后台调度服务</span>
        <span className="flex items-center gap-2">
          <Badge tone={worker.status === "healthy" ? "emerald" : worker.status === "stale" ? "red" : "zinc"}>
            {worker.status === "healthy" ? "运行正常" : worker.status === "stale" ? "心跳异常" : "等待启动"}
          </Badge>
          {worker.failingJobs > 0 ? (
            <Badge tone="red">
              {worker.failingJobs} 项任务失败 · 最多连续 {worker.consecutiveFailures} 次
            </Badge>
          ) : null}
          {worker.lastSeenAt ? (
            <span className="text-xs text-zinc-500">
              最后心跳{" "}
              {worker.ageSeconds !== null && worker.ageSeconds < 60
                ? "刚刚"
                : `${formatDuration(worker.ageSeconds ?? 0)}前`}
            </span>
          ) : null}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard label="监控目标" value={s.total} />
        <StatCard label="正常" value={s.up} tone="emerald" />
        <StatCard label="宕机" value={s.down} tone="red" />
        <StatCard label="不稳定" value={s.degraded} tone="amber" />
        <StatCard label="证书临期" value={s.sslExpiring} tone="amber" hint="≤ 30 天" />
        <StatCard label="疑似被墙" value={s.gfwSuspected} tone="red" hint="启发式判定" />
      </div>

      <TargetTable targets={rows} tags={tags} probeIntervalMinutes={readProbeSettings().intervalMinutes} />
    </div>
  );
}
