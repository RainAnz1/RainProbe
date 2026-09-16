import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { HostMetricsChart } from "@/components/HostMetricsChart";
import { Badge, Card, StatCard } from "@/components/ui";
import {
  formatBytes,
  formatBytesPerSec,
  formatDateTime,
  formatDuration,
  formatPercent,
} from "@/lib/format";
import { getLatestHostMetrics, getProbeNodes, HOST_METRICS_FRESH_SECONDS } from "@/lib/queries";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "节点详情" };

const REGION_LABEL: Record<string, string> = {
  cn: "国内",
  overseas: "海外",
  "": "未分类",
};

/** 与节点列表同一套色阶：<70% 正常、70–90% 注意、>90% 危险。 */
function usageTone(pct: number | null): "zinc" | "emerald" | "amber" | "red" {
  if (pct === null) return "zinc";
  if (pct > 90) return "red";
  if (pct >= 70) return "amber";
  return "emerald";
}

export default async function NodeDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const node = (await getProbeNodes()).find((n) => n.id === id);
  if (!node) notFound();

  const m = await getLatestHostMetrics(node.id);
  const memUsedBytes =
    m && m.memTotalBytes !== null && m.memAvailableBytes !== null
      ? m.memTotalBytes - m.memAvailableBytes
      : null;

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <Link className="text-xs text-zinc-500 hover:text-zinc-300" href="/nodes">
          ← 返回探测节点
        </Link>
        <h1 className="mt-2 flex flex-wrap items-center gap-2 text-xl font-semibold text-zinc-100">
          {node.name}
          {node.isBuiltin ? <Badge tone="zinc">内置</Badge> : null}
          {node.isOnline ? <Badge tone="emerald">在线</Badge> : <Badge tone="zinc">离线</Badge>}
          {!node.enabled ? <Badge tone="zinc">已停用</Badge> : null}
        </h1>
        <p className="mt-1 text-sm text-zinc-500">
          {REGION_LABEL[node.region] ?? node.region}
          {node.isp ? ` · ${node.isp}` : ""} · 节点 ID <code className="font-mono">{node.id}</code>
          {m ? ` · 指标更新于 ${formatDateTime(m.ts)}` : ""}
        </p>
      </div>

      {!m ? (
        <section className="card text-sm text-zinc-400">
          <p>该节点尚未上报主机指标。</p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-zinc-500">
            <li>内置节点 `__local__` 由 worker 每分钟自动采集，无需任何配置。</li>
            <li>
              远程节点需要在 Agent 上开启 <code className="font-mono">AGENT_HOST_METRICS=true</code>
              （默认开启），并确认 Agent 版本支持主机指标。
            </li>
          </ul>
        </section>
      ) : (
        <>
          {!m.isFresh ? (
            <p className="rounded border border-amber-900 bg-amber-950/30 p-3 text-xs text-amber-200">
              数据已陈旧：最新一条指标是 {formatDateTime(m.ts)}，超过 {HOST_METRICS_FRESH_SECONDS} 秒未更新。
              下面显示的是最后一次成功采集的结果。
            </p>
          ) : null}
          {m.cpuPct === null ? (
            <p className="rounded border border-zinc-800 bg-zinc-900/50 p-3 text-xs text-zinc-400">
              CPU 使用率与网速需要两次采样才能得出增量，采集器刚启动时为空——这里显示「—」而不是 0，
              避免把「没有数据」画成「机器很闲」。下一个采样周期就会有值。
            </p>
          ) : null}
          {m.platform !== "linux" ? (
            <p className="rounded border border-zinc-800 bg-zinc-900/50 p-3 text-xs text-zinc-400">
              该节点运行在 <code className="font-mono">{m.platform || "未知平台"}</code> 上，
              平均负载、网络吞吐与进程列表依赖 <code className="font-mono">/proc</code>，仅 Linux 可用。
            </p>
          ) : null}

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <StatCard
              label="CPU"
              value={formatPercent(m.cpuPct, 1)}
              tone={usageTone(m.cpuPct)}
              hint={m.cpuCount !== null ? `${m.cpuCount} 核` : undefined}
            />
            <StatCard
              label="内存"
              value={formatPercent(m.memUsedPct, 1)}
              tone={usageTone(m.memUsedPct)}
              hint={
                m.memTotalBytes !== null
                  ? `${formatBytes(memUsedBytes)} / ${formatBytes(m.memTotalBytes)}`
                  : undefined
              }
            />
            <StatCard
              label="磁盘"
              value={formatPercent(m.diskMaxUsedPct, 1)}
              tone={usageTone(m.diskMaxUsedPct)}
              hint={m.disks.length > 0 ? `${m.disks.length} 个挂载点最高值` : undefined}
            />
            <StatCard
              label="负载"
              value={m.load1?.toFixed(2) ?? "—"}
              hint={
                m.load5 !== null && m.load15 !== null
                  ? `5/15 分钟 ${m.load5.toFixed(2)} / ${m.load15.toFixed(2)}`
                  : undefined
              }
            />
            <StatCard
              label="运行时长"
              value={m.uptimeSec !== null ? formatDuration(m.uptimeSec) : "—"}
            />
            <StatCard
              label="进程数"
              value={m.procsTotal ?? "—"}
              hint={m.procsRunning !== null ? `运行中 ${m.procsRunning}` : undefined}
            />
          </div>

          <HostMetricsChart nodeId={node.id} />

          <Card title="磁盘">
            {m.disks.length === 0 ? (
              <p className="text-sm text-zinc-500">无挂载点数据。</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr>
                      <th className="table-th">挂载点</th>
                      <th className="table-th">文件系统</th>
                      <th className="table-th">已用</th>
                      <th className="table-th">可用</th>
                      <th className="table-th">容量</th>
                      <th className="table-th">使用率</th>
                    </tr>
                  </thead>
                  <tbody>
                    {m.disks.map((d) => (
                      <tr key={d.mount}>
                        <td className="table-td font-mono text-xs">{d.mount}</td>
                        <td className="table-td text-zinc-500">{d.fsType || "—"}</td>
                        <td className="table-td">
                          {formatBytes(
                            d.totalBytes !== null && d.freeBytes !== null
                              ? d.totalBytes - d.freeBytes
                              : null,
                          )}
                        </td>
                        <td className="table-td">{formatBytes(d.freeBytes)}</td>
                        <td className="table-td">{formatBytes(d.totalBytes)}</td>
                        <td className="table-td">
                          <span
                            className={
                              usageTone(d.usedPct) === "red"
                                ? "text-red-400"
                                : usageTone(d.usedPct) === "amber"
                                  ? "text-amber-400"
                                  : "text-emerald-400"
                            }
                          >
                            {formatPercent(d.usedPct, 1)}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {m.swapTotalBytes !== null && m.swapTotalBytes > 0 ? (
              <p className="mt-3 text-xs text-zinc-500">
                Swap {formatBytes(m.swapUsedBytes)} / {formatBytes(m.swapTotalBytes)}
              </p>
            ) : null}
          </Card>

          <Card
            title="网络"
            extra={
              <span className="text-xs text-zinc-500">
                合计 ↓ {formatBytesPerSec(m.netRxBytesPerSec)} · ↑{" "}
                {formatBytesPerSec(m.netTxBytesPerSec)}
              </span>
            }
          >
            {m.netInterfaces.length === 0 ? (
              <p className="text-sm text-zinc-500">
                无网卡速率数据。首次采样没有增量基线，回环与虚拟网卡（lo/veth/docker 等）不计入。
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr>
                      <th className="table-th">网卡</th>
                      <th className="table-th">下行</th>
                      <th className="table-th">上行</th>
                    </tr>
                  </thead>
                  <tbody>
                    {m.netInterfaces.map((n) => (
                      <tr key={n.iface}>
                        <td className="table-td font-mono text-xs">{n.iface}</td>
                        <td className="table-td">{formatBytesPerSec(n.rxBytesPerSec)}</td>
                        <td className="table-td">{formatBytesPerSec(n.txBytesPerSec)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title={`进程 Top ${m.topProcesses.length || 5}`}>
            {m.topProcesses.length === 0 ? (
              <p className="text-sm text-zinc-500">无进程数据。</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr>
                      <th className="table-th">PID</th>
                      <th className="table-th">进程名</th>
                      <th className="table-th">CPU</th>
                      <th className="table-th">常驻内存</th>
                    </tr>
                  </thead>
                  <tbody>
                    {m.topProcesses.map((p, i) => (
                      <tr key={`${p.pid ?? "?"}-${i}`}>
                        <td className="table-td text-zinc-500">{p.pid ?? "—"}</td>
                        <td className="table-td font-mono text-xs">{p.name}</td>
                        <td className="table-td">{formatPercent(p.cpuPct, 1)}</td>
                        <td className="table-td">{formatBytes(p.rssBytes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mt-3 text-xs text-zinc-500">
              仅记录进程名（<code className="font-mono">/proc/&lt;pid&gt;/comm</code>），
              不采集命令行参数与环境变量，避免泄露令牌或密码。
            </p>
          </Card>
        </>
      )}
    </div>
  );
}
