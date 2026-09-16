"use client";

import { useState } from "react";
import type { SlaReport, SlaReportPeriod } from "@/lib/status-page";

const PERIODS: { value: SlaReportPeriod; label: string }[] = [
  { value: "7d", label: "7 天" },
  { value: "30d", label: "30 天" },
  { value: "90d", label: "90 天" },
];

export function SlaReportClient({ initial }: { initial: SlaReport }) {
  const [report, setReport] = useState(initial);
  const [period, setPeriod] = useState<SlaReportPeriod>(initial.period);
  const [loading, setLoading] = useState(false);

  async function switchPeriod(p: SlaReportPeriod) {
    if (p === period && !loading) return;
    setPeriod(p);
    setLoading(true);
    try {
      const res = await fetch(`/api/status/report?period=${p}`);
      if (res.ok) {
        const data = await res.json();
        setReport(data);
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <div className="mb-4 flex gap-2">
        {PERIODS.map((p) => (
          <button
            key={p.value}
            onClick={() => switchPeriod(p.value)}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
              period === p.value
                ? "bg-zinc-700 text-zinc-100"
                : "bg-zinc-800/60 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>

      {period === "90d" && (
        <p className="mb-4 rounded-lg border border-amber-800/40 bg-amber-900/20 px-4 py-2 text-xs text-amber-300">
          探测数据仅保留 30 天，90 天周期的可用率可能显示「数据不足」；故障统计不受影响。
        </p>
      )}

      <div className={`rounded-2xl border border-zinc-800 bg-zinc-900/60 overflow-hidden ${loading ? "opacity-60" : ""}`}>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-zinc-800 text-left text-xs text-zinc-400">
              <th className="px-5 py-3 font-medium">服务</th>
              <th className="px-5 py-3 font-medium text-right">可用率</th>
              <th className="px-5 py-3 font-medium text-right">故障次数</th>
              <th className="px-5 py-3 font-medium text-right">总停机</th>
              <th className="px-5 py-3 font-medium text-right">MTTR</th>
            </tr>
          </thead>
          <tbody>
            {report.entries.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-5 py-8 text-center text-zinc-500">
                  暂无公开监控目标
                </td>
              </tr>
            ) : (
              report.entries.map((entry) => (
                <tr key={entry.id} className="border-b border-zinc-800/50 last:border-0">
                  <td className="px-5 py-3 text-zinc-200">{entry.name}</td>
                  <td className="px-5 py-3 text-right font-mono">
                    <UptimeCell value={entry.uptimePct} />
                  </td>
                  <td className="px-5 py-3 text-right font-mono text-zinc-300">
                    {entry.incidentCount}
                  </td>
                  <td className="px-5 py-3 text-right font-mono text-zinc-300">
                    {entry.totalDowntimeMin > 0 ? formatMinutes(entry.totalDowntimeMin) : "—"}
                  </td>
                  <td className="px-5 py-3 text-right font-mono text-zinc-300">
                    {entry.mttrMin !== null ? formatMinutes(entry.mttrMin) : "—"}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function UptimeCell({ value }: { value: number | null }) {
  if (value === null) return <span className="text-zinc-500">数据不足</span>;
  const cls = value >= 99.9 ? "text-emerald-400" : value >= 95 ? "text-amber-400" : "text-red-400";
  return <span className={cls}>{value.toFixed(2)}%</span>;
}

function formatMinutes(min: number): string {
  if (min < 60) return `${min} 分钟`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h < 24) return m ? `${h}h${m}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return `${d}d${h % 24}h`;
}
