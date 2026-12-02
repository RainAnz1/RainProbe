import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { TargetTable } from "@/components/TargetTable";
import { Badge } from "@/components/ui";
import { getWorkerHealth } from "@/lib/health";
import { getTargetsWithStatus } from "@/lib/queries";
import { readProbeSettings } from "@/lib/probe-settings";
import { getTagsWithCount } from "@/lib/tags";

export const dynamic = "force-dynamic";

export default async function OverviewPage() {
  const [rows, worker, tags] = await Promise.all([
    getTargetsWithStatus(),
    getWorkerHealth(),
    getTagsWithCount(),
  ]);
  const active = rows.filter((r) => r.target.enabled);
  const issues = active
    .map((r) => {
      const reasons = [];
      if (r.status === "down") reasons.push("无法连接");
      if (r.status === "degraded") reasons.push("连接不稳定");
      if (r.target.sslMonitor && r.sslStatus && r.sslStatus !== "valid") reasons.push("证书异常");
      else if (r.target.sslMonitor && r.sslDaysLeft !== null && r.sslDaysLeft <= 30)
        reasons.push(`证书剩余 ${r.sslDaysLeft} 天`);
      if (r.gfwVerdict === "suspected_blocked") reasons.push("疑似被墙");
      return { target: r.target, status: r.status, reasons };
    })
    .filter((r) => r.reasons.length)
    .sort((a, b) => Number(b.status === "down") - Number(a.status === "down"));
  return (
    <div className="space-y-6">
      <AutoRefresh seconds={60} />
      <section className="border-b border-zinc-800 pb-6 pt-3">
        <p className="text-sm text-zinc-400">监控总览</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">
          {issues.length
            ? `${issues.length} 个目标需要关注`
            : active.length
              ? "暂无已知异常"
              : "尚无启用的监控目标"}
        </h1>
        <p className="mt-2 text-sm text-zinc-400">
          {active.length} 个目标正在监控 · {active.filter((r) => r.status === "pending").length}{" "}
          个等待首次探测
        </p>
        {issues.length > 0 && (
          <ul className="mt-5 divide-y divide-zinc-800">
            {issues.map(({ target, reasons, status }) => (
              <li key={target.id} className="flex flex-wrap items-center gap-3 py-2">
                <Link href={`/targets/${target.id}`} className="font-medium hover:text-emerald-400">
                  {target.name} ↗
                </Link>
                <Badge tone={status === "down" ? "red" : "amber"}>{reasons.join(" · ")}</Badge>
              </li>
            ))}
          </ul>
        )}
        {(worker.status !== "healthy" || worker.failingJobs > 0) && (
          <Link href="/system" className="mt-4 inline-block text-sm text-amber-400">
            后台调度{worker.status === "starting" ? "等待启动" : "需要检查"} · 查看系统状态 ↗
          </Link>
        )}
      </section>
      <TargetTable targets={rows} tags={tags} probeIntervalMinutes={readProbeSettings().intervalMinutes} />
    </div>
  );
}
