"use client";

import { useEffect, useState } from "react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useChartTheme } from "@/lib/chart-theme";
import { formatDateTime, formatUptime } from "@/lib/format";

type SeriesPoint = { ts: number; latencyMs: number | null; okCount: number; failCount: number };
type ApiData = { range: string; uptime: number | null; series: SeriesPoint[] };

const RANGES: Array<{ value: string; label: string }> = [
  { value: "24h", label: "24 小时" },
  { value: "7d", label: "7 天" },
  { value: "30d", label: "30 天" },
];

export function LatencyChart({ targetId }: { targetId: number }) {
  const [range, setRange] = useState("24h");
  const [data, setData] = useState<ApiData | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const chart = useChartTheme();

  useEffect(() => {
    let active = true;
    const load = (showLoading: boolean) => {
      if (showLoading) setLoading(true);
      fetch(`/api/targets/${targetId}/probes?range=${range}`)
        .then((res) => { if (!res.ok) throw new Error(); return res.json(); })
        .then((d: ApiData) => {
          if (active) {
            setFailed(false);
            setData(d);
            setLoading(false);
          }
        })
        .catch(() => {
          if (active) { setFailed(true); setLoading(false); }
        });
    };
    load(true);
    // 与总览页的 AutoRefresh 节奏一致；静默轮询，避免每分钟闪现加载态
    const timer = setInterval(() => load(false), 60_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [targetId, range, reload]);

  const series = data?.series ?? [];
  const hasData = series.some((p) => p.latencyMs !== null);
  const hasFailures = series.some((p) => p.failCount > 0);

  return (
    <section className="card">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-200">延迟趋势</h2>
          <p className="mt-0.5 text-xs text-zinc-500">区间可用率 {formatUptime(!failed && data?.range === range ? data.uptime : null)}</p>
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
      <div className="h-64">
        {loading ? (
          <div className="flex h-full items-center justify-center text-sm text-zinc-500">加载中…</div>
        ) : failed ? (
          <div role="alert" className="flex h-full items-center justify-center gap-3 text-sm">无法读取探测数据 <button type="button" className="btn btn-ghost" onClick={() => setReload((v) => v + 1)}>重试</button></div>
        ) : !hasData && !hasFailures ? (
          <div className="flex h-full items-center justify-center text-sm text-zinc-500">
            暂无探测数据，等待下一轮自动探测。
          </div>
        ) : !hasData ? (
          <div className="flex h-full flex-col items-center justify-center text-sm text-red-400">
            区间内所有探测均失败
            <span className="mt-1 text-xs text-zinc-500">
              目标在此区间持续不可达（宕机或疑似被墙），无可用延迟样本。
            </span>
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={series} margin={{ top: 5, right: 8, bottom: 0, left: 0 }}>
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
                }}
                labelFormatter={(ts) => formatDateTime(Number(ts))}
                formatter={(value) => [`${value} ms`, "延迟"]}
              />
              <Area
                type="monotone"
                dataKey="latencyMs"
                stroke={chart.series[0]}
                strokeWidth={1.5}
                fill="url(#latencyFill)"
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
