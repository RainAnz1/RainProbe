"use client";

import { useEffect, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { type ChartTheme, useChartTheme } from "@/lib/chart-theme";
import { formatBytesPerSec, formatDateTime } from "@/lib/format";

export interface HostMetricBucketPoint {
  ts: number;
  cpuPct: number | null;
  cpuPctMax: number | null;
  memUsedPct: number | null;
  memUsedPctMax: number | null;
  diskMaxUsedPct: number | null;
  load1: number | null;
  netRxBytesPerSec: number | null;
  netTxBytesPerSec: number | null;
  sampleCount: number;
}

type ApiData = { range: string; bucketSeconds: number; series: HostMetricBucketPoint[] };

// 保留期只有 14 天，给 30 天会画出半张空图，所以这里只提供两个区间。
const RANGES: Array<{ value: string; label: string }> = [
  { value: "24h", label: "24 小时" },
  { value: "7d", label: "7 天" },
];

// 坐标轴和提示框的样式跟着主题走，所以由 `useChartTheme()` 的返回值现算，
// 不能再是模块级常量——模块级的值只会在首次加载时求值一次，切换主题不会更新。
function axisProps(chart: ChartTheme) {
  return {
    stroke: chart.axis,
    tick: { fontSize: 11 },
    tickLine: false,
    axisLine: false,
  } as const;
}

function tooltipStyle(chart: ChartTheme) {
  return {
    background: chart.tooltipBg,
    border: `1px solid ${chart.tooltipBorder}`,
    borderRadius: 8,
    fontSize: 12,
  } as const;
}

function timeTick(ts: number): string {
  return new Date(ts * 1000).toLocaleTimeString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

interface PanelProps {
  title: string;
  hint?: string;
  hasData: boolean;
  children: React.ReactElement;
}

function Panel({ title, hint, hasData, children }: PanelProps) {
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between">
        <h3 className="text-xs font-semibold text-zinc-300">{title}</h3>
        {hint ? <span className="text-xs text-zinc-600">{hint}</span> : null}
      </div>
      <div className="h-44">
        {hasData ? (
          <ResponsiveContainer width="100%" height="100%">
            {children}
          </ResponsiveContainer>
        ) : (
          <div className="flex h-full items-center justify-center text-xs text-zinc-600">
            该区间无可用数据
          </div>
        )}
      </div>
    </div>
  );
}

export function HostMetricsChart({ nodeId }: { nodeId: string }) {
  const [range, setRange] = useState("24h");
  const [data, setData] = useState<ApiData | null>(null);
  const [loading, setLoading] = useState(true);
  const chart = useChartTheme();
  const AXIS = axisProps(chart);
  const TOOLTIP_STYLE = tooltipStyle(chart);

  useEffect(() => {
    let active = true;
    const load = (showLoading: boolean) => {
      if (showLoading) setLoading(true);
      fetch(`/api/nodes/${encodeURIComponent(nodeId)}/metrics?range=${range}`, {
        cache: "no-store",
      })
        .then((res) => res.json())
        .then((d: ApiData) => {
          if (active) {
            setData(d);
            setLoading(false);
          }
        })
        .catch(() => {
          if (active) setLoading(false);
        });
    };
    load(true);
    // 静默轮询，与 LatencyChart 同一节奏，避免每分钟闪现加载态
    const timer = setInterval(() => load(false), 60_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [nodeId, range]);

  const series = data?.series ?? [];
  const hasUsage = series.some((p) => p.cpuPct !== null || p.memUsedPct !== null);
  const hasLoad = series.some((p) => p.load1 !== null);
  const hasNet = series.some((p) => p.netRxBytesPerSec !== null || p.netTxBytesPerSec !== null);

  return (
    <section className="card">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-200">资源趋势</h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            采样间隔 60 秒，图上每点为 {Math.round((data?.bucketSeconds ?? 300) / 60)} 分钟聚合
          </p>
        </div>
        <div className="flex gap-1 rounded-lg border border-zinc-800 p-1">
          {RANGES.map((r) => (
            <button
              key={r.value}
              type="button"
              onClick={() => setRange(r.value)}
              className={`rounded-md px-2.5 py-1 text-xs transition-colors ${
                range === r.value
                  ? "bg-emerald-500/15 text-emerald-300"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="flex h-44 items-center justify-center text-sm text-zinc-500">加载中…</div>
      ) : series.length === 0 ? (
        <div className="flex h-44 items-center justify-center text-center text-sm text-zinc-500">
          暂无主机指标。内置节点由 worker 每分钟自动采集；远程节点需要在 Agent 上开启
          <code className="mx-1 font-mono text-xs">AGENT_HOST_METRICS</code>。
        </div>
      ) : (
        <div className="space-y-5">
          <Panel title="CPU 与内存使用率" hint="曲线断开表示该时段无数据" hasData={hasUsage}>
            <LineChart data={series} margin={{ top: 5, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid stroke={chart.grid} strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="ts"
                type="number"
                domain={["dataMin", "dataMax"]}
                tickFormatter={timeTick}
                minTickGap={48}
                {...AXIS}
                axisLine
              />
              {/* 百分比轴固定 0–100，否则 0–3% 的闲置曲线会被拉满整屏，看着像满载 */}
              <YAxis domain={[0, 100]} width={44} unit="%" {...AXIS} />
              <Tooltip
                contentStyle={TOOLTIP_STYLE}
                labelFormatter={(ts) => formatDateTime(Number(ts))}
                formatter={(value, name) => [`${Number(value).toFixed(1)}%`, String(name)]}
              />
              <Line
                type="monotone"
                dataKey="cpuPct"
                name="CPU"
                stroke={chart.series[0]}
                strokeWidth={1.5}
                dot={false}
                connectNulls={false}
                isAnimationActive={false}
              />
              <Line
                type="monotone"
                dataKey="cpuPctMax"
                name="CPU 峰值"
                stroke={chart.series[0]}
                strokeWidth={1}
                strokeDasharray="3 3"
                dot={false}
                connectNulls={false}
                isAnimationActive={false}
              />
              <Line
                type="monotone"
                dataKey="memUsedPct"
                name="内存"
                stroke={chart.series[1]}
                strokeWidth={1.5}
                dot={false}
                connectNulls={false}
                isAnimationActive={false}
              />
            </LineChart>
          </Panel>

          <Panel title="1 分钟平均负载" hasData={hasLoad}>
            <LineChart data={series} margin={{ top: 5, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid stroke={chart.grid} strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="ts"
                type="number"
                domain={["dataMin", "dataMax"]}
                tickFormatter={timeTick}
                minTickGap={48}
                {...AXIS}
                axisLine
              />
              <YAxis width={44} {...AXIS} />
              <Tooltip
                contentStyle={TOOLTIP_STYLE}
                labelFormatter={(ts) => formatDateTime(Number(ts))}
                formatter={(value) => [Number(value).toFixed(2), "负载"]}
              />
              <Line
                type="monotone"
                dataKey="load1"
                name="负载"
                stroke={chart.series[2]}
                strokeWidth={1.5}
                dot={false}
                connectNulls={false}
                isAnimationActive={false}
              />
            </LineChart>
          </Panel>

          <Panel title="网络吞吐" hasData={hasNet}>
            <LineChart data={series} margin={{ top: 5, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid stroke={chart.grid} strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="ts"
                type="number"
                domain={["dataMin", "dataMax"]}
                tickFormatter={timeTick}
                minTickGap={48}
                {...AXIS}
                axisLine
              />
              <YAxis width={72} tickFormatter={(v: number) => formatBytesPerSec(v)} {...AXIS} />
              <Tooltip
                contentStyle={TOOLTIP_STYLE}
                labelFormatter={(ts) => formatDateTime(Number(ts))}
                formatter={(value, name) => [formatBytesPerSec(Number(value)), String(name)]}
              />
              <Line
                type="monotone"
                dataKey="netRxBytesPerSec"
                name="下行"
                stroke={chart.series[0]}
                strokeWidth={1.5}
                dot={false}
                connectNulls={false}
                isAnimationActive={false}
              />
              <Line
                type="monotone"
                dataKey="netTxBytesPerSec"
                name="上行"
                stroke={chart.series[3]}
                strokeWidth={1.5}
                dot={false}
                connectNulls={false}
                isAnimationActive={false}
              />
            </LineChart>
          </Panel>
        </div>
      )}
    </section>
  );
}
