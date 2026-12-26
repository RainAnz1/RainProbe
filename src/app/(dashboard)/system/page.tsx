import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { authEnabled, adminTokenConfigured } from "@/lib/admin-session";
import { readShowSettings } from "@/lib/show-settings";
import { ShowSettings } from "@/components/ShowSettings";
import type { Metadata } from "next";
import { ProbeSettingsForm } from "@/components/ProbeSettingsForm";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Badge, Card, StatCard, type Tone } from "@/components/ui";
import { formatDateTime, formatDuration } from "@/lib/format";
import { MAX_PROBE_INTERVAL_MINUTES, MIN_PROBE_INTERVAL_MINUTES, readProbeSettings } from "@/lib/probe-settings";
import { getRuntimeSnapshot } from "@/lib/runtime";

export const metadata: Metadata = { title: "系统状态" };
export const dynamic = "force-dynamic";

const JOB_STATUS: Record<string, { label: string; tone: Tone }> = {
  pending: { label: "等待首次运行", tone: "zinc" },
  running: { label: "运行中", tone: "sky" },
  healthy: { label: "正常", tone: "emerald" },
  failing: { label: "连续失败", tone: "red" },
  overdue: { label: "运行逾期", tone: "amber" },
};

export default async function SystemPage() {
  const settings = await readShowSettings();
  const canPublish = authEnabled() && adminTokenConfigured();
  const choices = canPublish ? await db.select({
    id: schema.targets.id,
    name: schema.targets.name,
    host: schema.targets.host,
    monitored: schema.targets.enabled,
    alias: schema.showTargets.alias,
    published: schema.showTargets.published,
    showAddress: schema.showTargets.showAddress,
    groupId: schema.showTargets.groupId,
  }).from(schema.targets)
    .leftJoin(schema.showTargets, eq(schema.targets.id, schema.showTargets.targetId))
    .orderBy(schema.targets.name, schema.targets.id) : [];
  const runtime = await getRuntimeSnapshot();
  const overdueJobs = runtime.jobs.filter((job) => job.status === "overdue").length;
  const { intervalMinutes } = readProbeSettings();
  return (
    <div className="space-y-6">
      <AutoRefresh seconds={30} />
      <div>
        <h1 className="text-xl font-semibold text-zinc-100">系统状态</h1>
        <p className="mt-1 text-sm text-zinc-500">
          版本与后台调度状态 · 每 30 秒自动刷新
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

      <Card title="公开状态页"><ShowSettings settings={settings} canPublish={canPublish} rows={choices} /></Card>
      <Card title="探测设置">
        <ProbeSettingsForm
          intervalMinutes={intervalMinutes}
          minMinutes={MIN_PROBE_INTERVAL_MINUTES}
          maxMinutes={MAX_PROBE_INTERVAL_MINUTES}
        />
      </Card>

      <Card
        title={<span id="scheduler" className="scroll-mt-32">后台调度任务</span>}
        extra={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={runtime.worker.status === "healthy" ? "emerald" : runtime.worker.status === "stale" ? "red" : "amber"}>
              Worker {runtime.worker.status === "healthy" ? "在线" : runtime.worker.status === "stale" ? "心跳中断" : "等待首次心跳"}
            </Badge>
            <Badge tone={runtime.worker.failingJobs ? "red" : "zinc"}>{runtime.worker.failingJobs} 项失败</Badge>
            <Badge tone={overdueJobs ? "amber" : "zinc"}>{overdueJobs} 项逾期</Badge>
          </div>
        }
      >
        <p className="mb-2 text-xs text-zinc-400">
          最近心跳 {runtime.worker.lastSeenAt === null ? "尚未收到" : formatDateTime(runtime.worker.lastSeenAt, { seconds: true })}
          {" · 心跳和任务完成时间均为北京时间"}
        </p>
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
                    <td className="px-3 py-3 text-xs text-zinc-400">{job.lastSuccessAt === null ? "尚未成功" : formatDateTime(job.lastSuccessAt, { seconds: true })}</td>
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
