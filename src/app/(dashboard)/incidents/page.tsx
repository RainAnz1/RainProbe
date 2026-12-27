import type { Metadata } from "next";
import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Badge, StatusBadge } from "@/components/ui";
import { getIncidentLists } from "@/lib/queries";
import { PROBE_ERROR_LABELS } from "@/lib/probes/probe-error";
import { formatDateTime, formatDuration } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "事件" };

export default async function IncidentsPage() {
  // eslint-disable-next-line react-hooks/purity -- server-rendered snapshot
  const now = Math.floor(Date.now() / 1000);
  const { active, recent } = await getIncidentLists(now);
  return (
    <div className="mx-auto max-w-4xl space-y-8">
      <AutoRefresh seconds={60} />
      <h1 className="text-2xl font-semibold">监控事件</h1>
      {[
        { label: "进行中", rows: active },
        { label: "最近结束", rows: recent },
      ].map(({ label, rows }) => (
        <section key={label}>
          <h2 className="mb-2 text-sm font-semibold text-zinc-400">
            {label} · {rows.length}
          </h2>
          {rows.length === 0 && (
            <p className="border-t border-zinc-800 py-4 text-sm text-zinc-400">暂无{label}事件</p>
          )}
          <ul className="divide-y divide-zinc-800 border-y border-zinc-800">
            {rows.map((r) => (
              <li key={r.id} className="py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={`/targets/${r.targetId}`} className="break-all font-semibold hover:text-emerald-400">
                    {r.name} ↗
                  </Link>
                  {r.connection ? (
                    <>
                      <StatusBadge status={r.connection.status} />
                      {r.connection.status === "down" && r.connection.errorKind && (
                        <span className="text-sm text-red-300">{PROBE_ERROR_LABELS[r.connection.errorKind]}</span>
                      )}
                      {r.connection.ts !== null && (
                        <span className="text-xs text-zinc-400">上次探测 {formatDateTime(r.connection.ts, { seconds: true })}</span>
                      )}
                    </>
                  ) : (
                    <Badge tone={r.end ? "zinc" : "amber"}>
                      {r.kind === "ssl" ? "证书" : r.kind === "down" ? "连接异常" : "辅助可达性异常"}
                    </Badge>
                  )}
                </div>
                <p className="my-1 break-words text-sm text-zinc-300">{r.kind === "down" && "首次异常 · "}{r.summary}</p>
                <p className="text-xs text-zinc-400">
                  #{r.id} · {formatDateTime(r.start)} 开始 ·{" "}
                  {r.end ? `${formatDateTime(r.end)} 结束` : "进行中"} · 持续{" "}
                  {formatDuration(Math.max(0, (r.end ?? now) - r.start))}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
