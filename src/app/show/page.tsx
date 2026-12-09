import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/AutoRefresh";
import { PublicStatusGroups } from "@/components/PublicStatusGroups";
import { ThemeToggle } from "@/components/ThemeToggle";
import { formatDateTime } from "@/lib/format";
import { publicServices } from "@/lib/show-page";

export const dynamic = "force-dynamic";
export const metadata = { title: "服务运行状态", robots: { index: false, follow: false } };

export default async function ShowPage() {
  const services = await publicServices();
  if (!services) notFound();

  const affected = services.filter((service) => service.status === "down" || service.status === "degraded").length;
  const hasOutage = services.some((service) => service.status === "down");
  const waiting = services.filter((service) => service.status === "pending" || service.status === "stale").length;
  const last = services.reduce((latest, service) => Math.max(latest, service.last ?? 0), 0);
  const headline = affected
    ? `${affected} 项服务异常`
    : !services.length
      ? "暂无公开服务"
      : waiting === services.length
        ? "等待最新探测"
        : waiting
          ? "部分服务等待探测"
          : "所有服务运行正常";
  const banner = hasOutage
    ? "border-red-800 bg-red-900/30 text-red-300"
    : affected
      ? "border-amber-800 bg-amber-900/30 text-amber-300"
      : waiting || !services.length
        ? "border-sky-800 bg-sky-900/30 text-sky-300"
        : "border-emerald-800 bg-emerald-900/30 text-emerald-300";

  return (
    <main className="mx-auto max-w-4xl space-y-5 px-4 py-8 sm:px-6 sm:py-12">
      <AutoRefresh seconds={60} />
      <header className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <svg width="40" height="40" viewBox="0 0 64 64" className="shrink-0" aria-hidden="true">
            <rect width="64" height="64" rx="14" className="fill-zinc-800" />
            <path d="M10 34h10l6-14 10 24 6-10h12" className="fill-none stroke-emerald-400"
              strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <div>
            <p className="text-xs font-medium text-zinc-400">RainProbe</p>
            <h1 className="text-xl font-semibold text-zinc-100 sm:text-2xl">服务运行状态</h1>
          </div>
        </div>
        <ThemeToggle />
      </header>
      <section className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border px-4 py-4 ${banner}`}>
        <h2 className="flex items-center gap-2 font-semibold">
          <span className="h-2 w-2 shrink-0 rounded-full bg-current" />{headline}
        </h2>
        {last > 0 && <p className="text-xs text-zinc-300">最近探测 {formatDateTime(last)}（北京时间）</p>}
      </section>
      <PublicStatusGroups services={services} />
    </main>
  );
}
