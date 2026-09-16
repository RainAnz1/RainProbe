import type { Metadata } from "next";
import { desc } from "drizzle-orm";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Badge } from "@/components/ui";
import { db, schema } from "@/lib/db";
import { formatDateTime, formatDuration } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "事件" };

const KIND_META: Record<string, { label: string; tone: "red" | "amber" | "sky" }> = {
  down: { label: "宕机", tone: "red" },
  ssl: { label: "证书", tone: "amber" },
  gfw: { label: "被墙", tone: "sky" },
};

/** 计算事件持续时长文案（resolvedAt 为空表示进行中，取当前时间） */
function durationText(startedAt: number, resolvedAt: number | null): string {
  const end = resolvedAt ?? Math.floor(Date.now() / 1000);
  return formatDuration(Math.max(1, end - startedAt));
}

export default async function IncidentsPage() {
  type Incident = typeof schema.incidents.$inferSelect;
  const rows: Incident[] = await db
    .select()
    .from(schema.incidents)
    .orderBy(desc(schema.incidents.startedAt))
    .limit(100);
  const names = new Map<number, string>();
  for (const t of await db.select().from(schema.targets) as { id: number; name: string }[]) {
    names.set(t.id, t.name);
  }

  return (
    <div className="space-y-6">
      <AutoRefresh seconds={60} />
      <h1 className="text-lg font-semibold">事件</h1>
      <div className="card overflow-hidden !p-0">
        {rows.length === 0 ? (
          <div className="px-5 py-16 text-center text-sm text-zinc-500">暂无事件。</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px]">
              <thead className="border-b border-zinc-800">
                <tr>
                  <th className="table-th">开始时间</th>
                  <th className="table-th">目标</th>
                  <th className="table-th">类型</th>
                  <th className="table-th">摘要</th>
                  <th className="table-th">状态</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((i) => {
                  const kind = KIND_META[i.kind] ?? { label: i.kind, tone: "sky" as const };
                  return (
                    <tr
                      key={i.id}
                      className="border-b border-zinc-800/60 last:border-0 hover:bg-zinc-800/30"
                    >
                      <td className="table-td font-mono text-xs">{formatDateTime(i.startedAt)}</td>
                      <td className="table-td">{names.get(i.targetId) ?? `#${i.targetId}`}</td>
                      <td className="table-td">
                        <Badge tone={kind.tone}>{kind.label}</Badge>
                      </td>
                      <td className="table-td max-w-[320px] truncate text-zinc-400">{i.summary}</td>
                      <td className="table-td">
                        {i.resolvedAt ? (
                          <span className="text-zinc-500">
                            已恢复 · 持续 {durationText(i.startedAt, i.resolvedAt)}
                          </span>
                        ) : (
                          <span className="text-red-400">
                            进行中 · 已持续 {durationText(i.startedAt, null)}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
