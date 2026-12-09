"use client";

import { useState } from "react";
import { StatusHistory } from "@/components/StatusHistory";
import { formatLatency, formatUptime } from "@/lib/format";
import type { PublicService } from "@/lib/show-page";

const serviceStatus = {
  up: { dot: "bg-emerald-500", label: "正常" },
  degraded: { dot: "bg-amber-500", label: "连接不稳定" },
  down: { dot: "bg-red-500", label: "不可用" },
  pending: { dot: "bg-sky-500", label: "等待探测" },
  stale: { dot: "bg-sky-500", label: "数据过期" },
} satisfies Record<PublicService["status"], { dot: string; label: string }>;

export function PublicStatusGroups({ services }: { services: PublicService[] }) {
  const [selected, setSelected] = useState<string | null>();
  const groups = new Map<string | null, PublicService[]>();
  for (const service of services) {
    const members = groups.get(service.group);
    if (members) members.push(service);
    else groups.set(service.group, [service]);
  }
  const filtered = selected !== undefined && groups.has(selected);

  if (!services.length) return null;
  return (
    <div className="space-y-4">
      {groups.size > 1 && (
        <div role="group" aria-label="筛选公开分组" className="flex flex-wrap gap-2">
          {([undefined, ...groups.keys()]).map((name) => {
            const active = name === (filtered ? selected : undefined);
            return (
              <button key={name === undefined ? "all" : name === null ? "ungrouped" : `group:${name}`}
                type="button" aria-pressed={active} onClick={() => setSelected(name)}
                className={`max-w-full break-words rounded-md border px-3 py-1.5 text-sm ${active
                  ? "border-emerald-400 bg-emerald-900 text-emerald-300"
                  : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-600"}`}>
                {name === undefined ? "全部" : name ?? "未分组"}
              </button>
            );
          })}
        </div>
      )}
      {[...groups].filter(([name]) => !filtered || name === selected).map(([name, members]) => (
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
      <details className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3">
        <summary className="cursor-pointer text-sm font-medium">近 30 天可用率概览</summary>
        <dl className="mt-2 grid gap-2 sm:grid-cols-2">
          {services.map((service, index) => (
            <div key={`${service.alias}:${index}`} className="flex justify-between gap-3 border-t border-zinc-800 pt-2 text-sm">
              <dt className="min-w-0 break-words">{service.alias}</dt>
              <dd className="shrink-0 font-mono">{formatUptime(service.uptime)}</dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}
