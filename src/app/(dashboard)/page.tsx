import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { TargetTable } from "@/components/TargetTable";
import { Badge } from "@/components/ui";
import { formatRelative } from "@/lib/format";
import { getJobHealth, getMonitoringHealth, getWorkerHealth } from "@/lib/health";
import { PROBE_ERROR_LABELS } from "@/lib/probes/probe-error";
import { SSL_STATUS_LABELS } from "@/lib/probes/ssl";
import { getTargetsWithStatus, summarize, type TargetWithStatus } from "@/lib/queries";
import { readProbeSettings } from "@/lib/probe-settings";
import { getTagsWithCount } from "@/lib/tags";

export const dynamic = "force-dynamic";

function attentionReasons(row: TargetWithStatus) {
  const reasons: string[] = [];
  if (row.monitoringStatus === "down") {
    reasons.push(row.lastErrorKind && row.lastErrorKind !== "unknown" ? PROBE_ERROR_LABELS[row.lastErrorKind] : "探测失败");
  }
  if (row.monitoringStatus === "degraded") reasons.push("重试后连通");
  if (row.monitoringStatus === "recovering") {
    reasons.push(`恢复确认中 · 连续成功 ${row.recoveryCount}/${row.target.recoveryThreshold} 次`);
  }
  if (row.target.sslMonitor && row.sslStatus && row.sslStatus !== "valid") {
    reasons.push(SSL_STATUS_LABELS[row.sslStatus]);
  } else if (row.target.sslMonitor && row.sslDaysLeft !== null && row.sslDaysLeft <= 30) {
    reasons.push(`证书剩余 ${row.sslDaysLeft} 天`);
  }
  if (row.gfwVerdict === "suspected_blocked") reasons.push("疑似被墙");
  if (!reasons.length && row.hasOpenIncident) reasons.push("仍有未关闭事件");
  return reasons;
}

export default async function OverviewPage() {
  // eslint-disable-next-line react-hooks/purity -- server-rendered snapshot
  const now = Math.floor(Date.now() / 1000);
  const { intervalMinutes } = readProbeSettings();
  const [rows, worker, jobs, tags] = await Promise.all([
    getTargetsWithStatus(now, intervalMinutes),
    getWorkerHealth(now),
    getJobHealth(now),
    getTagsWithCount(),
  ]);
  const summary = summarize(rows);
  const active = summary.total - summary.disabled;
  const issues = rows
    .filter((r) => r.target.enabled)
    .map((row) => ({ row, reasons: attentionReasons(row) }))
    .filter(({ reasons }) => reasons.length)
    .sort((a, b) => Number(b.row.monitoringStatus === "down") - Number(a.row.monitoringStatus === "down"));
  const health = getMonitoringHealth(worker, jobs);
  const scheduling = [
    worker.status === "starting" && "等待后台首次心跳",
    worker.status === "stale" && `后台心跳中断，上次心跳在${formatRelative(worker.lastSeenAt, now)}`,
    ...jobs.filter((j) => j.status === "overdue" || j.status === "failing")
      .map((j) => `${j.label}${j.status === "overdue" ? "逾期" : "失败"}`),
    summary.stale && `${summary.stale} 个目标超过 3 个周期未更新`,
  ].filter(Boolean);
  let headline = "暂无已知异常";
  if (!active) headline = "尚无启用的监控目标";
  else if (issues.length) headline = `${issues.length} 个目标需要关注`;
  else if (summary.stale || health !== "healthy") headline = "监控数据需要核实";
  else if (summary.pending === active) headline = "等待首次探测";

  return (
    <div className="space-y-6">
      <AutoRefresh seconds={60} />
      <section className="border-b border-zinc-800 pb-6 pt-3">
        <p className="text-sm text-zinc-400">监控总览</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">{headline}</h1>
        <p className="mt-2 text-sm text-zinc-400">
          {active} 个目标已启用
          {summary.pending > 0 && ` · ${summary.pending} 个等待首次探测`}
          {summary.disabled > 0 && ` · ${summary.disabled} 个已停用`}
        </p>
        {(health !== "healthy" || summary.stale > 0) && (
          <Link href="/system#scheduler"
            className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-800/50 bg-amber-950/30 px-4 py-3 text-sm text-amber-300">
            <span>{scheduling.join(" · ") || "后台调度异常"}</span>
            <span className="shrink-0 underline">查看后台调度 ↗</span>
          </Link>
        )}
        {issues.length > 0 && (
          <ul aria-label="需要关注的目标" tabIndex={issues.length > 5 ? 0 : undefined}
            className="mt-5 max-h-64 divide-y divide-zinc-800 overflow-y-auto">
            {issues.map(({ row, reasons }) => (
              <li key={row.target.id} className="flex flex-wrap items-center gap-3 py-2">
                <Link href={`/targets/${row.target.id}`} className="break-all font-medium hover:text-emerald-400">
                  {row.target.name} ↗
                </Link>
                <Badge tone={row.monitoringStatus === "down" ? "red" : "amber"}>{reasons.join(" · ")}</Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
      <TargetTable targets={rows} tags={tags} probeIntervalMinutes={intervalMinutes} now={now} />
    </div>
  );
}
