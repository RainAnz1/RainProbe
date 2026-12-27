"use client";

import { useId, useMemo, useState } from "react";
import { formatDateTime, formatLatency, formatUptime } from "@/lib/format";
import type { ProbeQuality } from "@/lib/probe-quality";
import { httpStatusFamily, httpStatusLabel, PROBE_ERROR_LABELS } from "@/lib/probes/probe-error";

type Period = ProbeQuality["periods"][number];

const periodTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

function periodLabel(period: Period, seconds: number) {
  const start = periodTime.format(period.start * 1000);
  const end = periodTime.format((period.start + seconds) * 1000);
  const result = period.total
    ? `探测 ${period.total} 次 · 重试后成功 ${period.retried} 次 · 失败 ${period.failed} 次`
    : "无样本";
  const peak = period.maxLatencyAt === null ? ""
    : ` · 最慢 ${formatLatency(period.maxLatencyMs)}（${formatDateTime(period.maxLatencyAt, { seconds: true })} 起测）`;
  return `${start} – ${end} · ${result}${peak}`;
}

function QualityTimeline({ periods, periodSeconds, maxLatencyAt }: ProbeQuality) {
  const [selected, setSelected] = useState<number | "slowest" | null>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  const hint = useId();
  const labels = useMemo(() => periods.map((p) => periodLabel(p, periodSeconds)), [periods, periodSeconds]);
  const latestIssue = periods.reduce((last, p, i) => p.failed || p.retried ? i : last, -1);
  const defaultIndex = latestIssue < 0 ? periods.length - 1 : latestIssue;
  const slowest = maxLatencyAt === null ? -1 : periods.findIndex((p) => p.maxLatencyAt === maxLatencyAt);
  const chosen = selected === "slowest" ? (slowest < 0 ? defaultIndex : slowest) : selected ?? defaultIndex;
  const active = hovered ?? chosen;
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap justify-between gap-2 text-xs text-zinc-400">
        <div className="flex flex-wrap gap-x-3">
          <span>每格 {periodSeconds / 3600} 小时 · 北京时间</span>
          {slowest >= 0 && (
            <button type="button" aria-controls={hint} className="text-sky-400 hover:underline"
              onClick={() => { setHovered(null); setSelected(selected === "slowest" ? null : "slowest"); }}>
              {selected === "slowest" ? "返回默认时段" : "定位最慢探测"}
            </button>
          )}
        </div>
        <span className="flex flex-wrap gap-x-3">
          <span className="text-emerald-400">全程首试成功</span>
          <span className="text-amber-400">有重试</span>
          <span className="text-red-400">有失败</span>
          <span>无样本</span>
        </span>
      </div>
      <div className="flex gap-0.5 sm:gap-1" role="group" aria-label="分时段探测结果，可用左右方向键切换"
        onPointerLeave={() => setHovered(null)}>
        {periods.map((period, index) => {
          const color = period.failed ? "bg-red-500" : period.retried ? "bg-amber-500"
            : period.total ? "bg-emerald-500" : "bg-zinc-700";
          return (
            <button type="button" key={index} aria-label={labels[index]}
              tabIndex={index === chosen ? 0 : -1}
              aria-pressed={index === active} aria-controls={hint}
              className={`h-7 min-w-0 flex-1 rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-zinc-100 ${color} ${index === active ? "ring-1 ring-zinc-200" : "opacity-75"}`}
              onPointerEnter={(event) => { if (event.pointerType === "mouse") setHovered(index); }}
              onClick={() => setSelected(index)}
              onFocus={() => { setHovered(null); setSelected(index); }}
              onKeyDown={(event) => {
                const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: periods.length - 1 }[event.key];
                if (next === undefined) return;
                event.preventDefault();
                event.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus();
              }} />
          );
        })}
      </div>
      <div className="flex items-center gap-2 text-xs text-zinc-400">
        <button type="button" className="size-9 shrink-0 rounded border border-zinc-700 disabled:opacity-40 sm:hidden"
          aria-label="上一时段" disabled={chosen === 0} onClick={() => setSelected(chosen - 1)}>←</button>
        <p id={hint} aria-live="polite" className="min-w-0 flex-1 leading-relaxed tabular-nums">
          {hovered === null && selected === null && latestIssue >= 0 && "最近异常时段 · "}
          {labels[active]}
        </p>
        <button type="button" className="size-9 shrink-0 rounded border border-zinc-700 disabled:opacity-40 sm:hidden"
          aria-label="下一时段" disabled={chosen === periods.length - 1} onClick={() => setSelected(chosen + 1)}>→</button>
      </div>
    </div>
  );
}

function FailureBreakdown({ failures, httpFailures = [] }: Pick<ProbeQuality, "failures" | "httpFailures">) {
  if (!failures.length) return null;
  const families = new Map<string, number>();
  let withoutCode = failures.find(({ kind }) => kind === "http_status")?.count ?? 0;
  for (const { status, count } of httpFailures) {
    const family = httpStatusFamily(status);
    families.set(family, (families.get(family) ?? 0) + count);
    withoutCode -= count;
  }

  return (
    <details className="border-t border-zinc-800 pt-3 text-sm">
      <summary className="cursor-pointer text-zinc-300">
        主要失败原因 · {PROBE_ERROR_LABELS[failures[0].kind]} {failures[0].count} 次
        {families.size > 0 && (
          <span className="mt-1 flex flex-wrap gap-x-4 text-xs tabular-nums text-red-300">
            {[...families].sort(([a], [b]) => a.localeCompare(b)).map(([family, count]) => (
              <span key={family}>HTTP {family} · {count} 次</span>
            ))}
          </span>
        )}
      </summary>
      <ul className="mt-3 space-y-2 text-xs tabular-nums">
        {failures.map(({ kind, count, lastAt }) => (
          <li key={kind}>
            <div className="flex flex-wrap justify-between gap-x-4">
              <span>{PROBE_ERROR_LABELS[kind]} · {count} 次</span>
              <span className="text-zinc-400">最近一次 {formatDateTime(lastAt, { seconds: true })}（北京时间）</span>
            </div>
            {kind === "http_status" && httpFailures.length > 0 && (
              <ul className="mt-2 space-y-1.5 border-l border-zinc-700 pl-3">
                {httpFailures.map((item) => (
                  <li key={item.status} className="flex flex-wrap justify-between gap-x-4">
                    <span>{httpStatusLabel(item.status)} · {item.count} 次</span>
                    <span className="text-zinc-400">最近一次 {formatDateTime(item.lastAt, { seconds: true })}（北京时间）</span>
                  </li>
                ))}
                {withoutCode > 0 && <li>无具体状态码 · {withoutCode} 次</li>}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function ProbeQualitySummary({ quality, uptime }: { quality: ProbeQuality; uptime: number | null }) {
  const { total, direct, retried, failed, failures, latencySamples } = quality;
  const metrics = [
    ["可用率", formatUptime(uptime), `成功 ${total - failed} / ${total} 次`],
    ["首试成功率", formatUptime(quality.firstTryPct), `直接成功 ${direct} 次`],
    ["延迟中位数", formatLatency(quality.p50Ms), `平均 ${formatLatency(quality.avgLatencyMs)}`],
    ["P95 延迟", formatLatency(quality.p95Ms), `最慢 ${formatLatency(quality.maxLatencyMs)}`],
  ];
  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 gap-4 border-y border-zinc-800 py-4 sm:grid-cols-4">
        {metrics.map(([label, value, note]) => (
          <div key={label}>
            <dt className="text-xs text-zinc-400">{label}</dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums text-zinc-100">{value}</dd>
            <dd className="text-xs tabular-nums text-zinc-400">{note}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm tabular-nums">
        <span>探测 {total} 次</span>
        <span className={retried ? "text-amber-400" : "text-zinc-400"}>重试后成功 {retried} 次</span>
        <span className={failed ? "text-red-400" : "text-zinc-400"}>失败 {failed} 次</span>
      </div>
      <QualityTimeline {...quality} />
      <FailureBreakdown failures={failures} httpFailures={quality.httpFailures} />
      <details className="text-xs leading-relaxed text-zinc-400">
        <summary className="cursor-pointer">统计口径 · {latencySamples} 个有效延迟样本</summary>
        <p className="mt-2">按部署机实际记录的探测轮次计算，含写入历史的手动探测。重试后成功计入可用率，首试成功率只计无需重试的成功。无样本时段不参与计算。调整超时和重试次数会保留此前样本。</p>
        <p>延迟取成功轮次中有耗时记录的最后一次尝试，不含此前的重试等待。P95 表示至少 95% 的样本不超过此值，少于 20 个样本时等于最慢值。</p>
        <p>TCP 记录建连时间，HTTP 记录收到响应头所需时间（含重定向），ICMP 记录往返时间。</p>
        {failures.some(({ kind }) => kind === "http_status") && (
          <p>HTTP 分类只统计最终失败的轮次，按最后一次尝试的实际响应码分组。超出预期范围的 2xx、3xx 也会计入。重定向超限等无具体码的异常只计入总数。</p>
        )}
      </details>
    </div>
  );
}
