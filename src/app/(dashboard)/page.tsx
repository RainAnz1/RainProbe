import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Badge, StatCard, StatusBadge } from "@/components/ui";
import { formatDuration, formatLatency, formatUptime } from "@/lib/format";
import { getWorkerHealth } from "@/lib/health";
import { GFW_VERDICT_LABEL, type GfwVerdict } from "@/lib/probes/classify";
import { SSL_STATUS_LABELS, type SslStatus } from "@/lib/probes/ssl";
import { getTargetsWithStatus, summarize } from "@/lib/queries";

export const dynamic = "force-dynamic";

export default function OverviewPage() {
  const rows = getTargetsWithStatus();
  const s = summarize(rows);
  const worker = getWorkerHealth();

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

      <div className="card overflow-hidden !p-0">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-5 py-4">
          <h2 className="text-sm font-semibold">监控目标</h2>
          <span className="text-xs text-zinc-500">每 5 分钟自动探测 · 页面 60 秒自动刷新</span>
        </div>
        {rows.length === 0 ? (
          <div className="px-5 py-16 text-center text-sm text-zinc-500">
            还没有监控目标，点击右上角「添加监控」开始。
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px]">
              <thead className="border-b border-zinc-800">
                <tr>
                  <th className="table-th">状态</th>
                  <th className="table-th">目标</th>
                  <th className="table-th">检测方式</th>
                  <th className="table-th">延迟</th>
                  <th className="table-th">24h 可用率</th>
                  <th className="table-th">证书</th>
                  <th className="table-th">被墙检测</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr
                    key={r.target.id}
                    className="border-b border-zinc-800/60 last:border-0 hover:bg-zinc-800/30"
                  >
                    <td className="table-td">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <StatusBadge status={r.status} />
                        {!r.target.enabled ? <Badge tone="zinc">已停用</Badge> : null}
                      </span>
                    </td>
                    <td className="table-td">
                      <Link
                        href={`/targets/${r.target.id}`}
                        className="font-medium text-zinc-100 hover:text-emerald-400"
                      >
                        {r.target.name}
                      </Link>
                      <div className="font-mono text-xs text-zinc-500">
                        {r.target.host}:{r.target.port}
                        {r.target.groupName ? (
                          <span className="ml-2 text-zinc-600">{r.target.groupName}</span>
                        ) : null}
                      </div>
                    </td>
                    <td className="table-td">
                      <Badge tone="zinc">{r.target.checkMethod.toUpperCase()}</Badge>
                    </td>
                    <td className="table-td font-mono">{formatLatency(r.lastLatencyMs)}</td>
                    <td className="table-td font-mono">{formatUptime(r.uptime24h)}</td>
                    <td className="table-td">
                      {r.sslStatus && r.sslStatus !== "valid" ? (
                        <Badge tone="red">
                          {SSL_STATUS_LABELS[r.sslStatus as SslStatus] ?? r.sslStatus}
                        </Badge>
                      ) : r.sslDaysLeft === null ? (
                        <span className="text-zinc-600">—</span>
                      ) : (
                        <span
                          className={`font-mono ${
                            r.sslDaysLeft <= 7
                              ? "text-red-400"
                              : r.sslDaysLeft <= 30
                                ? "text-amber-400"
                                : "text-zinc-300"
                          }`}
                        >
                          {r.sslDaysLeft} 天
                        </span>
                      )}
                    </td>
                    <td className="table-td">
                      {r.gfwVerdict === null ? (
                        <span className="text-zinc-600">—</span>
                      ) : (
                        <Badge
                          tone={
                            r.gfwVerdict === "ok"
                              ? "emerald"
                              : r.gfwVerdict === "suspected_blocked" ||
                                  r.gfwVerdict === "confirmed_blocked"
                                ? "red"
                                : "zinc"
                          }
                        >
                          {GFW_VERDICT_LABEL[r.gfwVerdict as GfwVerdict] ?? r.gfwVerdict}
                        </Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
