"use client";

import { useState } from "react";
import { StatusHistory } from "@/components/StatusHistory";
import { formatDateTime, formatLatency, formatUptime } from "@/lib/format";
import type { PublicService } from "@/lib/show-page";

const serviceStatus = {
  up: { dot: "bg-emerald-500", label: "正常" },
  degraded: { dot: "bg-amber-500", label: "连接不稳定" },
  recovering: { dot: "bg-sky-500", label: "恢复确认中" },
  down: { dot: "bg-red-500", label: "不可用" },
  pending: { dot: "bg-sky-500", label: "等待探测" },
  stale: { dot: "bg-sky-500", label: "数据过期" },
} satisfies Record<PublicService["status"], { dot: string; label: string }>;

/** 分组刷新后可能被撤下，横幅、列表和可用率都回到全部公开服务。 */
export function publicStatusView(services: PublicService[], selected?: string | null) {
  const names = [...new Set(services.map((service) => service.group))];
  const active = selected !== undefined && names.includes(selected) ? selected : undefined;
  const visible = active === undefined ? services : services.filter((service) => service.group === active);
  const groups = new Map<string | null, PublicService[]>();
  for (const service of visible) {
    const members = groups.get(service.group);
    if (members) members.push(service);
    else groups.set(service.group, [service]);
  }
  const affected = visible.filter((s) => s.status === "down" || s.status === "degraded").length;
  const hasOutage = visible.some((s) => s.status === "down");
  const recovering = visible.filter((s) => s.status === "recovering").length;
  const waiting = visible.filter((s) => s.status === "pending" || s.status === "stale").length;
  const last = visible.reduce((latest, s) => Math.max(latest, s.last ?? 0), 0);
  const summary = [
    affected && `${affected} 项服务异常`,
    recovering && `${recovering} 项恢复确认中`,
    waiting && `${waiting} 项等待最新探测`,
  ].filter(Boolean).join(" · ");
  const headline = summary || (!visible.length ? "暂无公开服务" : active === undefined ? "所有服务运行正常" : "本组服务运行正常");
  const banner = hasOutage
    ? "border-red-800 bg-red-900/30 text-red-300"
    : affected
      ? "border-amber-800 bg-amber-900/30 text-amber-300"
      : waiting || recovering || !visible.length
        ? "border-sky-800 bg-sky-900/30 text-sky-300"
        : "border-emerald-800 bg-emerald-900/30 text-emerald-300";
  return { names, active, visible, groups, headline, last, banner };
}

export function PublicStatusGroups({ services }: { services: PublicService[] }) {
  const [selected, setSelected] = useState<string | null>();
  const { names, active, visible, groups, headline, last, banner } = publicStatusView(services, selected);
  // 撤下的分组重新出现时，不要突然从“全部”跳回原筛选。
  if (selected !== active) setSelected(active);
  return (
    <div className="space-y-4">
      <section aria-live="polite" className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border px-4 py-4 ${banner}`}>
        <h2 className="flex min-w-0 items-center gap-2 font-semibold">
          <span className="h-2 w-2 shrink-0 rounded-full bg-current" />
          <span className="min-w-0 break-words">{active !== undefined && `${active ?? "未分组"} · `}{headline}</span>
        </h2>
        {last > 0 && <p className="text-xs text-zinc-300">最近探测 {formatDateTime(last)}（北京时间）</p>}
      </section>
      {names.length > 1 && (
        <div role="group" aria-label="筛选公开分组" className="flex flex-wrap gap-2">
          {[undefined, ...names].map((name) => (
            <button key={name === undefined ? "all" : name === null ? "ungrouped" : `group:${name}`}
              type="button" aria-pressed={name === active} onClick={() => setSelected(name)}
              className={`max-w-full break-words rounded-md border px-3 py-1.5 text-sm ${name === active
                ? "border-emerald-400 bg-emerald-900 text-emerald-300"
                : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-600"}`}>
              {name === undefined ? "全部" : name ?? "未分组"}
            </button>
          ))}
        </div>
      )}
      {[...groups].map(([name, members]) => (
        <details key={name === null ? "ungrouped" : `group:${name}`} open className="group rounded-lg border border-zinc-800 bg-zinc-900">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 font-medium [&::-webkit-details-marker]:hidden">
            <svg viewBox="0 0 24 24" width="16" height="16" className="shrink-0 fill-none stroke-current transition-transform group-open:rotate-90"
              strokeWidth="2" aria-hidden="true"><path d="m9 6 6 6-6 6" strokeLinecap="round" strokeLinejoin="round" /></svg>
            <span className="min-w-0 break-words">{name ?? "未分组"}</span>
            <span className="ml-auto shrink-0 text-xs text-zinc-400">{members.length} 项服务</span>
          </summary>
          <div className="divide-y divide-zinc-800 border-t border-zinc-800">
            {members.map((service, index) => {
              const status = serviceStatus[service.status];
              return (
                <section key={`${service.alias}:${index}`} className="px-4 py-4">
                  <div className="mb-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                    <div className="min-w-0">
                      <h3 className="break-words text-sm font-medium text-zinc-100">{service.alias}</h3>
                      {service.address && <p className="mt-0.5 break-all font-mono text-xs text-zinc-400">{service.address}</p>}
                      {service.status === "stale" && (
                        <p className="mt-1 text-xs text-zinc-400">上次探测 {formatDateTime(service.last)}（北京时间）</p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-300">
                      <span className="font-mono text-zinc-400" title="近 30 天可用率">{formatUptime(service.uptime)}</span>
                      {service.lastLatency !== null && <span className="font-mono" title="最新探测延迟">{formatLatency(service.lastLatency)}</span>}
                      <span className="inline-flex items-center gap-1.5">
                        <span className={`h-2 w-2 rounded-full ${status.dot}`} />{status.label}
                      </span>
                    </div>
                  </div>
                  <StatusHistory service={service} />
                </section>
              );
            })}
          </div>
        </details>
      ))}
      {visible.length > 0 && (
        <details className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3">
          <summary className="cursor-pointer text-sm font-medium">近 30 天可用率概览</summary>
          <dl className="mt-2 grid gap-2 sm:grid-cols-2">
            {visible.map((service, index) => (
              <div key={`${service.alias}:${index}`} className="flex justify-between gap-3 border-t border-zinc-800 pt-2 text-sm">
                <dt className="min-w-0 break-words">{service.alias}</dt>
                <dd className="shrink-0 font-mono">{formatUptime(service.uptime)}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </div>
  );
}
