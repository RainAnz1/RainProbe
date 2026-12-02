import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Badge, StatusBadge } from "@/components/ui";
import { ThemeToggle } from "@/components/ThemeToggle";
import { formatDateTime, formatUptime } from "@/lib/format";
import { publicServices } from "@/lib/show-page";

export const dynamic = "force-dynamic";
export const metadata = { title: "服务状态", robots: { index: false, follow: false } };

export default async function ShowPage() {
  const services = await publicServices();
  if (!services) notFound();
  const affected = services.filter((s) => s.status === "down" || s.status === "degraded").length;
  const last = services.reduce((ts, s) => Math.max(ts, s.last ?? 0), 0);
  const unknown = services.filter((s) => s.status === "pending" || s.status === "stale").length;
  const headline = affected
    ? `${affected} 项服务异常`
    : !services.length
      ? "暂无公开服务"
      : unknown === services.length
        ? "等待最新探测"
        : unknown
          ? "部分服务等待探测"
          : "所有服务运行正常";
  return (
    <main className="mx-auto max-w-3xl px-5 py-6">
      <AutoRefresh seconds={60} />
      <header className="flex items-center justify-between border-b border-zinc-800 pb-4">
        <strong className="text-emerald-400">RainProbe</strong>
        <div className="flex items-center gap-3">
          <ThemeToggle />
          <Link href="/login" className="text-sm text-zinc-400 hover:text-zinc-100">
            管理登录
          </Link>
        </div>
      </header>
      <section className="py-10">
        <p className="text-sm text-zinc-400">服务状态</p>
        <h1 className="mt-2 text-3xl font-semibold">{headline}</h1>
        {last > 0 && (
          <p className="mt-3 text-sm text-zinc-400">最近探测 {formatDateTime(last)}（北京时间）</p>
        )}
      </section>
      {services.map((s, index) => (
        <section key={index} className="border-t border-zinc-800 py-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="break-all font-medium">{s.alias}</h2>
            {s.status === "stale" ? <Badge>数据过期</Badge> : <StatusBadge status={s.status} />}
          </div>
          <div aria-hidden="true" className="mt-4 flex gap-1">
            {s.days.map((v, i) => (
              <span
                key={i}
                className={`h-4 min-w-0 flex-1 rounded-sm ${v === null ? "bg-zinc-700" : v === 1 ? "bg-emerald-500" : v === 0 ? "bg-red-500" : "bg-amber-500"}`}
              />
            ))}
          </div>
          <div className="mt-2 flex justify-between text-xs text-zinc-400">
            <span>近 30 天可用率 {formatUptime(s.uptime)}</span>
            <span>今天</span>
          </div>
        </section>
      ))}
      {services.length > 0 && (
        <p className="border-t border-zinc-800 pt-3 text-xs text-zinc-400">
          每日探测结果 · 绿为全部成功，黄为部分失败，红为全部失败，灰为无样本。
        </p>
      )}
    </main>
  );
}
