import type { ReactNode } from "react";
import { barToneOf, type BarTone, type DayBucket, type OverallStatus } from "@/lib/status-page";

const BAR_CLS: Record<BarTone, string> = {
  ok: "bg-emerald-500/80",
  partial: "bg-amber-400/80",
  bad: "bg-red-500/80",
  empty: "bg-zinc-800",
};

function dayTitle(day: DayBucket): string {
  if (day.uptime === null) return `${day.date} · 无数据`;
  return `${day.date} · 可用率 ${day.uptime.toFixed(1)}%（${day.total} 次探测）`;
}

/** 状态页经典的每日可用率条。缺失数据显示为灰色空档，不伪装成正常。 */
export function UptimeBars({ days }: { days: DayBucket[] }) {
  return (
    <div className="flex h-8 items-stretch gap-[2px]" aria-hidden="false">
      {days.map((day) => (
        <span
          key={day.date}
          title={dayTitle(day)}
          className={`min-w-[3px] flex-1 rounded-[2px] ${BAR_CLS[barToneOf(day)]}`}
        />
      ))}
    </div>
  );
}

const OVERALL_CLS: Record<OverallStatus, string> = {
  operational: "border-emerald-700/50 bg-emerald-900/30 text-emerald-200",
  degraded: "border-amber-700/50 bg-amber-900/30 text-amber-200",
  major_outage: "border-red-800/50 bg-red-900/30 text-red-200",
  unknown: "border-zinc-700 bg-zinc-800/60 text-zinc-300",
};

const OVERALL_DOT: Record<OverallStatus, string> = {
  operational: "bg-emerald-400",
  degraded: "bg-amber-400",
  major_outage: "bg-red-500",
  unknown: "bg-zinc-600",
};

export function OverallBanner({
  status,
  label,
  extra,
}: {
  status: OverallStatus;
  label: string;
  extra?: ReactNode;
}) {
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-5 py-4 ${OVERALL_CLS[status]}`}
    >
      <span className="flex items-center gap-3 text-base font-medium">
        <span className={`inline-block size-3 rounded-full ${OVERALL_DOT[status]}`} />
        {label}
      </span>
      {extra}
    </div>
  );
}
