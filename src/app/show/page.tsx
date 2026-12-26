import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/AutoRefresh";
import { PublicStatusGroups } from "@/components/PublicStatusGroups";
import { ThemeToggle } from "@/components/ThemeToggle";
import { publicServices } from "@/lib/show-page";

export const dynamic = "force-dynamic";
export const metadata = { title: "服务运行状态", robots: { index: false, follow: false } };

export default async function ShowPage() {
  const services = await publicServices();
  if (!services) notFound();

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
      <PublicStatusGroups services={services} />
    </main>
  );
}
