import type { ReactNode } from "react";
import type { MonitoringStatus } from "@/lib/queries";

export type Tone = "zinc" | "emerald" | "red" | "amber" | "sky";

const TONE_CLS: Record<Tone, string> = {
  zinc: "border-zinc-700 bg-zinc-800/60 text-zinc-300",
  emerald: "border-emerald-700/50 bg-emerald-900/30 text-emerald-300",
  red: "border-red-800/50 bg-red-900/30 text-red-300",
  amber: "border-amber-700/50 bg-amber-900/30 text-amber-300",
  sky: "border-sky-700/50 bg-sky-900/30 text-sky-300",
};

export function Badge({ children, tone = "zinc" }: { children: ReactNode; tone?: Tone }) {
  return (
    <span className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-xs ${TONE_CLS[tone]}`}>
      {children}
    </span>
  );
}

const STATUS: Record<MonitoringStatus, { label: string; tone: Tone; dot: string }> = {
  up: { label: "正常", tone: "emerald", dot: "bg-emerald-400" },
  down: { label: "不可用", tone: "red", dot: "bg-red-500" },
  degraded: { label: "不稳定", tone: "amber", dot: "bg-amber-400" },
  recovering: { label: "恢复确认中", tone: "sky", dot: "bg-sky-500" },
  pending: { label: "待检测", tone: "zinc", dot: "bg-zinc-600" },
  stale: { label: "数据过期", tone: "amber", dot: "bg-amber-400" },
  disabled: { label: "已停用", tone: "zinc", dot: "bg-zinc-600" },
};

export function StatusDot({ status }: { status: MonitoringStatus }) {
  return <span className={`inline-block size-2.5 shrink-0 rounded-full ${STATUS[status].dot}`} />;
}

export function StatusBadge({ status }: { status: MonitoringStatus }) {
  return (
    <Badge tone={STATUS[status].tone}>
      <span className="flex items-center gap-1.5">
        <StatusDot status={status} />
        {STATUS[status].label}
      </span>
    </Badge>
  );
}

export function StatCard({
  label,
  value,
  hint,
  tone = "zinc",
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  tone?: Tone;
}) {
  const valueColor =
    tone === "emerald"
      ? "text-emerald-400"
      : tone === "red"
        ? "text-red-400"
        : tone === "amber"
          ? "text-amber-400"
          : tone === "sky"
            ? "text-sky-400"
            : "text-zinc-100";
  return (
    <div className="card">
      <div className="text-xs text-zinc-500">{label}</div>
      <div className={`mt-1 font-mono text-2xl font-semibold ${valueColor}`}>{value}</div>
      {hint ? <div className="mt-1 text-xs text-zinc-500">{hint}</div> : null}
    </div>
  );
}

export function Card({
  title,
  extra,
  children,
}: {
  title: ReactNode;
  extra?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="card">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-zinc-200">{title}</h2>
        {extra}
      </div>
      {children}
    </section>
  );
}
