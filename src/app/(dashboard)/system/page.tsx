import type { Metadata } from "next";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Badge, Card, StatCard, type Tone } from "@/components/ui";
import { formatDuration } from "@/lib/format";
import { getProbeNodes } from "@/lib/queries";
import { getRuntimeSnapshot } from "@/lib/runtime";

export const metadata: Metadata = { title: "系统状态" };
export const dynamic = "force-dynamic";

function bytes(value: number | null): string {
  if (value === null) return "—";
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KiB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MiB`;
  return `${(value / 1024 ** 3).toFixed(1)} GiB`;
}

function time(value: number | null): string {
  return value ? new Date(value * 1000).toLocaleString("zh-CN", { hour12: false }) : "尚未运行";
}

const JOB_STATUS: Record<string, { label: string; tone: Tone }> = {
  disabled: { label: "已关闭", tone: "zinc" },
  pending: { label: "等待首次运行", tone: "zinc" },
  running: { label: "运行中", tone: "sky" },
  healthy: { label: "正常", tone: "emerald" },
  failing: { label: "连续失败", tone: "red" },
  overdue: { label: "运行逾期", tone: "amber" },
};

export default async function SystemPage() {
  const runtime = await getRuntimeSnapshot();
  const nodes = await getProbeNodes();
  const onlineNodes = nodes.filter((n) => n.isOnline).length;
  const storageTone: Tone =
    runtime.storage.status === "healthy"
      ? "emerald"
      : runtime.storage.status === "warning"
        ? "amber"
        : "red";

  return (
    <div className="space-y-6">
      <AutoRefresh seconds={30} />
      <div>
        <h1 className="text-xl font-semibold text-zinc-100">系统状态</h1>
        <p className="mt-1 text-sm text-zinc-500">
          版本、存储空间与 worker 调度状态 · 每 30 秒自动刷新
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="应用版本" value={`v${runtime.application.version}`} />
        <StatCard label="Git 提交" value={runtime.application.gitCommit} hint={runtime.application.environment} />
        <StatCard label="数据库结构" value={`v${runtime.application.schemaVersion}`} />
        <StatCard
          label="Web 运行时间"
          value={formatDuration(runtime.application.processUptimeSeconds)}
          hint={runtime.application.nodeVersion}
        />
      </div>

      <Card
        title="存储空间"
        extra={<Badge tone={storageTone}>{runtime.storage.status === "healthy" ? "正常" : runtime.storage.status === "warning" ? "空间偏低" : "需要处理"}</Badge>}
      >
        <div className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
          <div><div className="text-xs text-zinc-500">磁盘剩余</div><div className="mt-1 font-mono">{bytes(runtime.storage.freeBytes)}</div></div>
          <div><div className="text-xs text-zinc-500">磁盘使用率</div><div className="mt-1 font-mono">{runtime.storage.usedPercent === null ? "—" : `${runtime.storage.usedPercent.toFixed(1)}%`}</div></div>
          <div><div className="text-xs text-zinc-500">SQLite（含 WAL）</div><div className="mt-1 font-mono">{bytes(runtime.storage.databaseBytes)}</div></div>
          <div><div className="text-xs text-zinc-500">备份</div><div className="mt-1 font-mono">{runtime.storage.backupCount} 份 · {bytes(runtime.storage.backupBytes)}</div></div>
        </div>
        {runtime.storage.error ? <p className="mt-3 text-xs text-red-400">{runtime.storage.error}</p> : null}
      </Card>

      <Card
        title="探测节点"
        extra={
          <Badge tone={onlineNodes > 0 ? "emerald" : "red"}>
            {onlineNodes}/{nodes.length} 在线
          </Badge>
        }
      >
        <ul className="space-y-2 text-sm">
          {nodes.map((n) => (
            <li key={n.id} className="flex items-center justify-between gap-4">
              <span className="flex min-w-0 items-center gap-2">
                <span
                  className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                    n.isOnline ? "bg-emerald-400" : "bg-zinc-600"
                  }`}
                />
                <span className="truncate text-zinc-200">{n.name}</span>
                {n.isBuiltin ? <Badge tone="zinc">内置</Badge> : null}
              </span>
              <span className="shrink-0 text-xs text-zinc-500">
                {n.region === "cn" ? "国内" : n.region === "overseas" ? "海外" : "未分类"}
                {n.isp ? ` · ${n.isp}` : ""}
              </span>
            </li>
          ))}
        </ul>
      </Card>

      <Card
        title="后台调度任务"
        extra={
          <div className="flex items-center gap-2">
            <Badge tone={runtime.worker.status === "healthy" ? "emerald" : runtime.worker.status === "stale" ? "red" : "zinc"}>
              worker {runtime.worker.status === "healthy" ? "在线" : runtime.worker.status === "stale" ? "心跳中断" : "启动中"}
            </Badge>
            {runtime.worker.failingJobs ? <Badge tone="red">{runtime.worker.failingJobs} 项失败</Badge> : null}
          </div>
        }
      >
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="border-b border-zinc-800 text-left text-xs text-zinc-500">
              <tr><th className="py-2 pr-3">任务</th><th className="px-3 py-2">状态</th><th className="px-3 py-2">最后成功</th><th className="px-3 py-2">耗时</th><th className="px-3 py-2">连续失败</th><th className="py-2 pl-3">最近错误</th></tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {runtime.jobs.map((job) => {
                const presentation = JOB_STATUS[job.status];
                return (
                  <tr key={job.name}>
                    <td className="py-3 pr-3"><div className="text-zinc-200">{job.label}</div><div className="text-xs text-zinc-600">{job.schedule}</div></td>
                    <td className="px-3 py-3"><Badge tone={presentation.tone}>{presentation.label}</Badge></td>
                    <td className="px-3 py-3 text-xs text-zinc-400">{time(job.lastSuccessAt)}</td>
                    <td className="px-3 py-3 font-mono text-xs text-zinc-400">{job.lastDurationMs === null ? "—" : `${job.lastDurationMs} ms`}</td>
                    <td className="px-3 py-3 font-mono text-xs">{job.consecutiveFailures}</td>
                    <td className="max-w-xs truncate py-3 pl-3 text-xs text-red-300" title={job.lastError ?? undefined}>{job.lastError ?? "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
