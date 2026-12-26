"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useChartTheme } from "@/lib/chart-theme";
import { ProbeQualitySummary } from "@/components/ProbeQualitySummary";
import type { ProbeQuality } from "@/lib/probe-quality";
import { formatDateTime } from "@/lib/format";
import { isIsolatedLatencyPoint, withProbeGaps, type BucketPoint } from "@/lib/stats";

type ApiData = { probeRevision: number; uptime: number | null; quality: ProbeQuality; series: BucketPoint[]; bucketSeconds: number };
type ChartResult = { request: string; revision: number; data: ApiData | null; changed?: boolean };

const RANGES: Array<{ value: string; label: string }> = [
  { value: "24h", label: "24 小时" },
  { value: "7d", label: "7 天" },
  { value: "30d", label: "30 天" },
];

export function LatencyChart({ targetId, snapshotAt, latestProbeId, revision, intervalMinutes }: {
  targetId: number;
  snapshotAt: number;
  latestProbeId: number | null;
  revision: number;
  intervalMinutes: number;
}) {
  const router = useRouter();
  const [range, setRange] = useState("24h");
  const [onlyCurrent, setOnlyCurrent] = useState(false);
  const [result, setResult] = useState<ChartResult | null>(null);
  const [reload, setReload] = useState(0);
  const chart = useChartTheme();
  const scope = revision > 0 && onlyCurrent ? "current" : "all";
  const request = `/api/targets/${targetId}/probes?range=${range}&scope=${scope}`;

  useEffect(() => {
    // 随详情页刷新，同一秒内手动探测也可通过探测 ID 触发更新。
    const controller = new AbortController();
    const { signal } = controller;
    fetch(request, { signal, cache: "no-store" })
      .then((res) => {
        if (!res.ok) throw new Error();
        return res.json();
      })
      .then((data: ApiData) => {
        if (signal.aborted) return;
        if (!data?.quality || !Array.isArray(data.series)) throw new Error();
        if (data.probeRevision !== revision) {
          setResult({ request, revision, data: null, changed: true });
          router.refresh();
          return;
        }
        setResult({ request, revision, data });
      })
      .catch(() => {
        if (!signal.aborted) setResult({ request, revision, data: null });
      });
    return () => controller.abort();
  }, [request, revision, snapshotAt, latestProbeId, reload, router]);

  const current = result?.request === request && result.revision === revision ? result : null;
  const data = current?.data;
  const series = data?.series ?? [];
  const plot = data ? withProbeGaps(series, data.bucketSeconds, intervalMinutes) : [];
  const samples = series.filter((p) => p.latencyMs !== null).length;

  return (
    <section id="quality" className="card scroll-mt-32">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold text-zinc-200">服务质量</h2>
          {revision > 0 && (
            <label className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-zinc-400">
              <input type="checkbox" checked={onlyCurrent} onChange={(e) => setOnlyCurrent(e.target.checked)}
                className="size-3.5 accent-emerald-500" />
              仅看当前探测对象
              {data?.quality.hasEarlierSettings && <span className="text-amber-400">当前统计含旧配置样本</span>}
            </label>
          )}
        </div>
        <div className="flex gap-1 rounded-lg border border-zinc-800 p-1">
          {RANGES.map((r) => (
            <button
              key={r.value}
              type="button"
              aria-pressed={range === r.value}
              onClick={() => setRange(r.value)}
              className={`rounded-md px-2.5 py-1 text-xs transition-colors ${
                range === r.value ? "bg-emerald-500/15 text-emerald-300" : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>
      {data && data.quality.total > 0 && (
        <>
          <ProbeQualitySummary key={request} quality={data.quality} uptime={data.uptime} />
          <h3 className="mt-5 text-sm font-semibold text-zinc-200">
            延迟趋势
            <span className="ml-2 text-xs font-normal text-zinc-400">
              每 {data.bucketSeconds / 60} 分钟均值
              {plot.length > series.length && " · 长时间无采样处已断线"}
            </span>
          </h3>
        </>
      )}
      <div className={samples ? "mt-3 h-64" : "h-24"}>
        {!current ? (
          <div className="flex h-full items-center justify-center text-sm text-zinc-500">加载中…</div>
        ) : !data ? (
          <div role="alert" className="flex h-full items-center justify-center gap-3 text-sm">
            {current.changed ? "探测对象已变更，正在刷新详情。" : "无法读取探测数据"}
            <button type="button" className="btn btn-ghost" onClick={() => {
              setResult(null);
              setReload((v) => v + 1);
            }}>重试</button>
          </div>
        ) : data.quality.total === 0 ? (
          <div className="flex h-full items-center justify-center text-sm text-zinc-500">
            {scope === "current" ? "当前配置在此区间暂无探测记录，可取消勾选查看历史。" : "所选区间内没有探测记录。"}
          </div>
        ) : data.quality.failed === data.quality.total ? (
          <div className="flex h-full items-center justify-center text-sm text-red-400">
            区间内所有探测均失败，没有可用的延迟样本。
          </div>
        ) : !samples ? (
          <div className="flex h-full items-center justify-center text-sm text-zinc-500">
            区间内有成功的探测，但未记录延迟。
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={plot} margin={{ top: 5, right: 8, bottom: 0, left: 0 }}>
              <defs>
                <linearGradient id="latencyFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={chart.series[0]} stopOpacity={0.35} />
                  <stop offset="100%" stopColor={chart.series[0]} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke={chart.grid} strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="ts"
                type="number"
                domain={["dataMin", "dataMax"]}
                tickFormatter={(ts: number) =>
                  range !== "24h" ? new Date(ts * 1000).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit" }) : new Date(ts * 1000).toLocaleTimeString("zh-CN", {
                    timeZone: "Asia/Shanghai",
                    hour: "2-digit",
                    minute: "2-digit",
                    hour12: false,
                  })
                }
                stroke={chart.axis}
                tick={{ fontSize: 11 }}
                tickLine={false}
                minTickGap={48}
              />
              <YAxis
                stroke={chart.axis}
                tick={{ fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                width={56}
                unit="ms"
              />
              <Tooltip
                contentStyle={{
                  background: chart.tooltipBg,
                  border: `1px solid ${chart.tooltipBorder}`,
                  borderRadius: 8,
                  fontSize: 12,
                  maxWidth: "min(16rem, 70vw)",
                  whiteSpace: "normal",
                }}
                labelFormatter={(ts) => {
                  const bucket = plot.find((point) => point.ts === Number(ts));
                  const time = formatDateTime(Number(ts));
                  if (!bucket || !(bucket.okCount + bucket.failCount)) return time;
                  return `${time} · 成功 ${bucket.okCount} 次 · 失败 ${bucket.failCount} 次`;
                }}
                formatter={(value) => [`${value} ms`, "平均延迟"]}
              />
              <Area
                type="monotone"
                dataKey="latencyMs"
                stroke={chart.series[0]}
                strokeWidth={1.5}
                fill="url(#latencyFill)"
                dot={({ cx, cy, index }) => {
                  if (cx == null || cy == null || (samples > 48 && !isIsolatedLatencyPoint(plot, index))) return null;
                  return <circle cx={cx} cy={cy} r={2} fill={chart.series[0]} />;
                }}
                connectNulls={false}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </section>
  );
}
