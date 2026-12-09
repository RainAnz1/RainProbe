"use client";

import { useEffect, useId, useRef, useState } from "react";
import { formatLatency, formatUptime } from "@/lib/format";
import type { PublicService } from "@/lib/show-page";

const DAY = 86_400;
const dayLabel = new Intl.DateTimeFormat("zh-CN", {
  month: "short", day: "numeric", timeZone: "Asia/Shanghai",
});

function historyStatus(ratio: number | null) {
  if (ratio === null) return { color: "bg-zinc-700", label: "无探测样本" };
  if (ratio === 1) return { color: "bg-emerald-500", label: "可用" };
  if (ratio === 0) return { color: "bg-red-500", label: "不可用" };
  return { color: "bg-amber-500", label: "部分探测失败" };
}

function LatencyTrend({ hours }: { hours: (number | null)[] }) {
  const values = hours.filter((value) => value !== null);
  const min = Math.min(...values);
  const spread = Math.max(1, Math.max(...values) - min);
  const points = hours.map((value, index) => value === null ? null : {
    x: 3 + index / 23 * 234,
    y: 31 - (value - min) / spread * 25,
  });
  return (
    <svg viewBox="0 0 240 36" className="mt-1 h-9 w-full" aria-hidden="true">
      <path d="M0 34h240" className="stroke-zinc-700" strokeDasharray="3 4" />
      {points.map((point, index) => {
        if (!point) return null;
        const previous = points[index - 1];
        return previous ? (
          <line key={index} x1={previous.x} y1={previous.y} x2={point.x} y2={point.y}
            className="stroke-sky-400" strokeWidth="1.5" />
        ) : (
          <circle key={index} cx={point.x} cy={point.y} r="1.8" className="fill-sky-400" />
        );
      })}
    </svg>
  );
}

export function StatusHistory({ service }: { service: PublicService }) {
  const tooltipId = useId();
  const list = useRef<HTMLDivElement>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [tabDay, setTabDay] = useState(29);
  const [active, setActive] = useState<{ day: number; left: number; top: number; above: boolean } | null>(null);
  const open = active !== null;

  function cancelClose() {
    if (leaveTimer.current !== null) clearTimeout(leaveTimer.current);
    leaveTimer.current = null;
  }
  function closeSoon() {
    cancelClose();
    leaveTimer.current = setTimeout(() => setActive(null), 140);
  }
  function show(day: number, button: HTMLButtonElement) {
    cancelClose();
    const rect = button.getBoundingClientRect();
    const halfWidth = Math.min(144, (window.innerWidth - 24) / 2);
    const left = Math.max(halfWidth + 12, Math.min(window.innerWidth - halfWidth - 12, rect.left + rect.width / 2));
    const above = rect.top >= 192 || rect.top > window.innerHeight - rect.bottom;
    setActive({ day, left, top: above ? rect.top - 6 : rect.bottom + 6, above });
  }

  useEffect(() => {
    if (!open) return;
    const close = () => setActive(null);
    const outside = (event: PointerEvent) => {
      if (!list.current?.contains(event.target as Node)) close();
    };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  useEffect(() => () => {
    if (leaveTimer.current !== null) clearTimeout(leaveTimer.current);
  }, []);

  function date(day: number) {
    return dayLabel.format(new Date((service.firstDayTs + day * DAY) * 1000));
  }

  const dailyLatency = active ? service.latencyDays?.[active.day] : null;
  const activeRatio = active ? service.days[active.day] : null;
  return (
    <div ref={list} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setActive(null); }}>
      <div role="group" aria-label={`${service.alias}最近 30 天探测记录，方向键可逐日查看`}
        className="grid grid-cols-[repeat(30,minmax(0,1fr))] gap-0.5 sm:gap-1" onPointerLeave={closeSoon}>
        {service.days.map((ratio, day) => {
          const status = historyStatus(ratio);
          return (
            <button key={day} type="button" tabIndex={day === tabDay ? 0 : -1}
              aria-label={`${date(day)}，${status.label}`} aria-describedby={active?.day === day ? tooltipId : undefined}
              onFocus={(event) => { setTabDay(day); show(day, event.currentTarget); }}
              onPointerEnter={(event) => { if (event.pointerType !== "touch") show(day, event.currentTarget); }}
              onClick={(event) => show(day, event.currentTarget)}
              onKeyDown={(event) => {
                const next = { ArrowLeft: day - 1, ArrowRight: day + 1, Home: 0, End: 29 }[event.key];
                if (next === undefined) return;
                event.preventDefault();
                const buttons = event.currentTarget.parentElement?.querySelectorAll("button");
                buttons?.[Math.max(0, Math.min(29, next))]?.focus();
              }}
              className={`h-7 rounded-sm opacity-85 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-zinc-100 ${status.color}`} />
          );
        })}
      </div>
      <div className="mt-2 flex justify-between text-xs text-zinc-400">
        <span>{date(0)}</span>
        <span>今天</span>
      </div>
      {active && (
        <div id={tooltipId} role="tooltip" onPointerEnter={cancelClose} onPointerLeave={closeSoon}
          className={`fixed z-20 w-[min(18rem,calc(100vw-24px))] -translate-x-1/2 rounded-lg border border-zinc-700 bg-zinc-900 p-3 text-xs shadow-lg ${active.above ? "-translate-y-full" : ""}`}
          style={{ left: active.left, top: active.top }}>
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 font-medium text-zinc-100">
              <span className={`h-2 w-2 rounded-full ${historyStatus(activeRatio).color}`} />
              {historyStatus(activeRatio).label}
            </span>
            <span className="text-zinc-400">{date(active.day)}</span>
          </div>
          <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 border-t border-zinc-800 pt-2">
            {service.latencyDays && (
              <>
                <div><dt className="text-zinc-400">平均延迟</dt><dd className="mt-0.5 font-mono">{formatLatency(dailyLatency?.average)}</dd></div>
                <div><dt className="text-zinc-400">P95 延迟</dt><dd className="mt-0.5 font-mono">{formatLatency(dailyLatency?.p95)}</dd></div>
              </>
            )}
            <div><dt className="text-zinc-400">当日可用率</dt><dd className="mt-0.5 font-mono">{formatUptime(activeRatio === null ? null : activeRatio * 100)}</dd></div>
          </dl>
          {service.latencyDays && (
            <div className="mt-2 border-t border-zinc-800 pt-2 text-zinc-400">
              <p>当日 24 小时延迟趋势</p>
              {dailyLatency ? <LatencyTrend hours={dailyLatency.hours} /> : <p className="mt-1">暂无延迟样本</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
