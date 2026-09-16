import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ThemeToggle } from "@/components/ThemeToggle";
import { SlaReportClient } from "@/components/SlaReportClient";
import { getStatusPageConfig, getStatusPageReport } from "@/lib/status-page";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const config = await getStatusPageConfig();
  return {
    title: { absolute: `可用率报表 — ${config.title}` },
    robots: { index: false, follow: false },
  };
}

export default async function SlaReportPage() {
  const config = await getStatusPageConfig();
  if (!config.enabled) notFound();

  const report = await getStatusPageReport("30d");

  return (
    <main className="mx-auto max-w-3xl px-4 py-10">
      <header className="mb-6">
        <div className="flex items-start justify-between gap-4">
          <h1 className="text-2xl font-semibold text-zinc-100">可用率报表</h1>
          <ThemeToggle />
        </div>
        <p className="mt-2 text-sm text-zinc-400">{config.title}</p>
      </header>

      <SlaReportClient initial={report} />

      <footer className="mt-10 text-center text-xs text-zinc-600">
        <Link href="/status" className="text-zinc-500 hover:text-zinc-300">
          ← 返回状态页
        </Link>
      </footer>
    </main>
  );
}
