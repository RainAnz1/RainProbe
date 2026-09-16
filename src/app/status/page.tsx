import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/AutoRefresh";
import { OverallBanner, UptimeBars } from "@/components/StatusPageParts";
import { SubscribeForm } from "@/components/SubscribeForm";
import { ThemeToggle } from "@/components/ThemeToggle";
import { ANNOUNCEMENT_SEVERITY_LABEL, type AnnouncementSeverity } from "@/lib/announcements";
import { formatDateTime, formatDuration, formatUptime } from "@/lib/format";
import type { TargetStatus } from "@/lib/queries";
import {
  getStatusPageConfig,
  getStatusPageData,
  OVERALL_STATUS_LABEL,
} from "@/lib/status-page";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const config = await getStatusPageConfig();
  // 状态页对外公开，标题不套用管理界面的模板后缀。
  return {
    title: { absolute: config.title },
    description: config.description || "服务可用性状态",
    robots: { index: false, follow: false },
  };
}

const ENTRY_STATUS: Record<TargetStatus, { label: string; cls: string; dot: string }> = {
  up: { label: "正常", cls: "text-emerald-300", dot: "bg-emerald-400" },
  degraded: { label: "不稳定", cls: "text-amber-300", dot: "bg-amber-400" },
  down: { label: "中断", cls: "text-red-300", dot: "bg-red-500" },
  pending: { label: "待检测", cls: "text-zinc-400", dot: "bg-zinc-600" },
};

const SEVERITY_CLS: Record<AnnouncementSeverity, string> = {
  incident: "border-red-800/50 bg-red-900/20",
  maintenance: "border-sky-700/50 bg-sky-900/20",
  info: "border-zinc-700 bg-zinc-900/60",
};

const SEVERITY_TEXT: Record<AnnouncementSeverity, string> = {
  incident: "text-red-300",
  maintenance: "text-sky-300",
  info: "text-zinc-300",
};

export default async function StatusPage() {
  const config = await getStatusPageConfig();
  if (!config.enabled) notFound();

  const data = await getStatusPageData();
  const now = data.generatedAt;
  const smtpReady = Boolean(process.env.ALERT_SMTP_HOST?.trim());
  const subscribeEnabled = process.env.STATUS_SUBSCRIBE_ENABLED !== "false";

  return (
    <main className="mx-auto max-w-3xl px-4 py-10">
      <AutoRefresh seconds={60} />

      <header className="mb-6">
        <div className="flex items-start justify-between gap-4">
          <h1 className="text-2xl font-semibold text-zinc-100">{config.title}</h1>
          {/* 状态页不在 (dashboard) 分组里，没有导航栏，主题按钮要单独挂一次。 */}
          <ThemeToggle />
        </div>
        {config.description ? (
          <p className="mt-2 text-sm text-zinc-400">{config.description}</p>
        ) : null}
      </header>

      <OverallBanner
        status={data.overall}
        label={OVERALL_STATUS_LABEL[data.overall]}
        extra={
          <span className="text-xs opacity-70">更新于 {formatDateTime(now)}</span>
        }
      />

      {data.announcements.length > 0 ? (
        <section className="mt-6 space-y-3">
          {data.announcements.map((announcement) => (
            <article
              key={announcement.id}
              className={`rounded-2xl border p-5 ${SEVERITY_CLS[announcement.severity]}`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className={`text-xs font-medium ${SEVERITY_TEXT[announcement.severity]}`}>
                  {ANNOUNCEMENT_SEVERITY_LABEL[announcement.severity]}
                </span>
                <h2 className="text-sm font-semibold text-zinc-100">{announcement.title}</h2>
              </div>
              {announcement.body ? (
                <p className="mt-2 whitespace-pre-wrap text-sm text-zinc-400">{announcement.body}</p>
              ) : null}
              <p className="mt-2 text-xs text-zinc-500">
                {formatDateTime(announcement.startsAt)}
                {announcement.endsAt ? ` — ${formatDateTime(announcement.endsAt)}` : " 起"}
              </p>
            </article>
          ))}
        </section>
      ) : null}

      <section className="mt-6 space-y-3">
        {data.entries.length === 0 ? (
          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 px-5 py-16 text-center text-sm text-zinc-500">
            还没有公开任何监控目标。
            <br />
            在管理端编辑目标并勾选「在公开状态页展示」后，这里就会出现对应条目。
          </div>
        ) : (
          data.entries.map((entry) => {
            const meta = ENTRY_STATUS[entry.status];
            return (
              <article key={entry.id} className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="flex items-center gap-2 text-sm font-medium text-zinc-100">
                    <span className={`inline-block size-2.5 rounded-full ${meta.dot}`} />
                    {entry.name}
                  </h2>
                  <span className={`text-xs ${meta.cls}`}>
                    {meta.label}
                    {entry.openSince !== null && entry.status !== "up"
                      ? ` · 已持续 ${formatDuration(Math.max(1, now - entry.openSince))}`
                      : ""}
                  </span>
                </div>

                <div className="mt-4">
                  <UptimeBars days={entry.days} />
                  <div className="mt-2 flex items-center justify-between text-xs text-zinc-500">
                    <span>{data.windowDays} 天前</span>
                    <span className="font-mono text-zinc-400">
                      {formatUptime(entry.uptime)} 可用率
                    </span>
                    <span>今天</span>
                  </div>
                </div>
              </article>
            );
          })
        )}
      </section>

      {smtpReady && subscribeEnabled && (
        <section className="mt-8 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5">
          <h2 className="mb-3 text-sm font-medium text-zinc-200">订阅状态通知</h2>
          <p className="mb-3 text-xs text-zinc-400">
            输入邮箱订阅，当服务状态发生变化时收到邮件通知。
          </p>
          <SubscribeForm />
        </section>
      )}

      <footer className="mt-10 text-center text-xs text-zinc-600">
        每 5 分钟自动探测 · 页面 60 秒自动刷新 · 可用率按最近 {data.windowDays} 天的探测结果统计
        <div className="mt-2 flex items-center justify-center gap-3">
          <Link href="/status/report" className="text-zinc-500 hover:text-zinc-300">
            查看可用率报表
          </Link>
          <span className="text-zinc-700">·</span>
          <Link href="/" className="text-zinc-500 hover:text-zinc-300">
            返回管理
          </Link>
        </div>
      </footer>
    </main>
  );
}
