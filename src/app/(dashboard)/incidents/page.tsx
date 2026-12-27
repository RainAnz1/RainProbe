import type { Metadata } from "next";
import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Badge, StatusBadge } from "@/components/ui";
import { getIncidentTrace, parseIncidentId, TRACE_DELIVERY_LIMIT, TRACE_NOTICE_LIMIT } from "@/lib/incident-trace";
import { getIncidentLists } from "@/lib/queries";
import { httpStatusLabel, probeFailureLabel } from "@/lib/probes/probe-error";
import { formatDateTime, formatDuration } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "事件" };

function incidentKind(kind: string) {
  return kind === "ssl" ? "证书" : kind === "down" ? "连接异常" : "辅助可达性异常";
}

export default async function IncidentsPage({ searchParams }: {
  searchParams: Promise<{ id?: string | string[] }>;
}) {
  const id = parseIncidentId((await searchParams).id);
  // eslint-disable-next-line react-hooks/purity -- server-rendered snapshot
  const now = Math.floor(Date.now() / 1000);
  return (
    <div className="mx-auto max-w-4xl space-y-8">
      <AutoRefresh seconds={60} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">监控事件</h1>
        <form action="/incidents" method="get" className="flex flex-wrap items-center gap-2">
          <input key={id ?? "all"} name="id" aria-label="事件号" placeholder="事件号，如 #123"
            defaultValue={id ?? ""} inputMode="numeric" required className="input !w-40" />
          <button type="submit" className="btn btn-ghost">查询通知</button>
          {id !== undefined && <Link href="/incidents" className="text-sm text-sky-400 hover:underline">全部事件</Link>}
        </form>
      </div>
      {id === undefined ? <IncidentLists now={now} /> : id === null ? (
        <p role="alert" className="text-sm text-amber-300">请输入一个有效的事件号，如 123 或 #123。</p>
      ) : <IncidentTrace id={id} now={now} />}
    </div>
  );
}

async function IncidentLists({ now }: { now: number }) {
  const { active, recent } = await getIncidentLists(now);
  return (
    <>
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
                        <span className="text-sm text-red-300">
                          {probeFailureLabel(r.connection.errorKind, r.connection.httpStatus)}
                        </span>
                      )}
                      {r.connection.ts !== null && (
                        <span className="text-xs text-zinc-400">上次探测 {formatDateTime(r.connection.ts, { seconds: true })}</span>
                      )}
                    </>
                  ) : (
                    <Badge tone={r.end ? "zinc" : "amber"}>
                      {incidentKind(r.kind)}
                    </Badge>
                  )}
                </div>
                <p className="my-1 break-words text-sm text-zinc-300">{r.kind === "down" && "首次异常 · "}{r.summary}</p>
                <p className="text-xs text-zinc-400">
                  <Link href={`/incidents?id=${r.id}`} prefetch={false} className="text-sky-400 hover:underline">
                    #{r.id} 查看通知
                  </Link>
                  {" · "}{formatDateTime(r.start)} 开始 ·{" "}
                  {r.end ? `${formatDateTime(r.end)} 结束` : "进行中"} · 持续{" "}
                  {formatDuration(Math.max(0, (r.end ?? now) - r.start))}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

async function IncidentTrace({ id, now }: { id: number; now: number }) {
  const trace = await getIncidentTrace(id);
  if (!trace) {
    return <p className="text-sm text-zinc-400">未找到事件 #{id}。请核对编号，目标可能已删除或历史记录已清理。</p>;
  }
  const { incident, notifications, moreNotifications, moreDeliveries } = trace;
  const section = incident.kind === "ssl" ? "#certificate" : incident.kind === "gfw" ? "#reachability" : "";
  return (
    <section className="space-y-4">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-semibold">事件 #{id} · {incidentKind(incident.kind)}</h2>
          <Badge tone={incident.end === null ? "amber" : "zinc"}>{incident.end === null ? "进行中" : "已结束"}</Badge>
          <Link href={`/targets/${incident.targetId}${section}`} className="break-all text-sm text-sky-400 hover:underline">
            {incident.name} ↗
          </Link>
        </div>
        {incident.firstHttpStatus !== null && (
          <p className="mt-2 text-sm text-zinc-300">目标首次异常 · {httpStatusLabel(incident.firstHttpStatus)}</p>
        )}
        <p className="mt-2 text-xs text-zinc-400">
          {formatDateTime(incident.start, { seconds: true })} 开始
          {incident.end !== null && ` · ${formatDateTime(incident.end, { seconds: true })} 结束`}
          {" · 持续 "}{formatDuration(Math.max(0, (incident.end ?? now) - incident.start))} · 北京时间
        </p>
      </div>
      <h3 className="text-sm font-semibold text-zinc-300">通知与渠道投递 · 最新在前</h3>
      {(moreNotifications || moreDeliveries) && (
        <p className="text-xs text-amber-300">
          {moreNotifications && `仅显示最近 ${TRACE_NOTICE_LIMIT} 条通知。`}
          {moreDeliveries && `这些通知仅列出最近 ${TRACE_DELIVERY_LIMIT} 条渠道投递记录。`}
        </p>
      )}
      {notifications.length === 0 ? (
        <p className="text-sm text-zinc-400">没有关联的通知记录。可检查目标告警开关、静默与维护设置，历史记录也可能已清理。</p>
      ) : (
        <ol className="divide-y divide-zinc-800 border-y border-zinc-800">
          {notifications.map((notice) => (
            <li key={notice.id} className="space-y-2 py-4 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <strong>
                  {notice.action === "resolved" ? "恢复通知" : notice.action === "escalate"
                    ? `升级通知${notice.level ? ` · 第 ${notice.level} 级` : ""}` : "告警通知"}
                </strong>
                <span className="text-xs text-zinc-400">{formatDateTime(notice.ts, { seconds: true })}</span>
              </div>
              {notice.deliveries.length === 0 ? (
                <p className="text-xs text-zinc-400">{moreDeliveries ? "当前展示范围内没有渠道投递记录。" : "暂无渠道投递记录。"}</p>
              ) : (
                <ul className="space-y-2">
                  {notice.deliveries.map((row) => (
                    <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <Badge tone={row.ok ? "emerald" : "red"}>{row.ok ? "发送成功" : "发送失败"}</Badge>
                      <span>{row.channel} · 第 {row.attempt} 次</span>
                      {row.error && <span className="text-xs text-red-300">渠道错误 · {row.error}</span>}
                      <span className="text-xs text-zinc-400">{formatDateTime(row.ts, { seconds: true })}</span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
