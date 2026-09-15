import Link from "next/link";
import { AuthNav } from "@/components/AuthNav";

/** 管理界面布局：顶部导航、内容区和页脚。公开状态页不使用该布局。 */
export default function DashboardLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <>
      <header className="sticky top-0 z-10 border-b border-zinc-800/80 bg-zinc-950/80 backdrop-blur">
        <div className="mx-auto flex min-h-14 max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2">
          <Link href="/" className="flex items-center gap-2 text-sm font-semibold tracking-wide">
            <svg width="20" height="20" viewBox="0 0 64 64" aria-hidden="true">
              <rect width="64" height="64" rx="14" fill="#18181b" />
              <path
                d="M10 34h10l6-14 10 24 6-10h12"
                stroke="#34d399"
                strokeWidth="5"
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            Server SSL
          </Link>
          <nav className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-zinc-400">
            <Link href="/" className="hover:text-zinc-100">
              总览
            </Link>
            <Link href="/incidents" className="hover:text-zinc-100">
              事件
            </Link>
            <Link href="/alerts" className="hover:text-zinc-100">
              告警
            </Link>
            <Link href="/announcements" className="hover:text-zinc-100">
              公告
            </Link>
            <Link href="/tags" className="hover:text-zinc-100">
              标签管理
            </Link>
            <Link href="/backups" className="hover:text-zinc-100">
              备份
            </Link>
            <Link href="/system" className="hover:text-zinc-100">
              系统
            </Link>
            <Link href="/security" className="hover:text-zinc-100">
              安全
            </Link>
            <a href="/status" target="_blank" rel="noopener" className="hover:text-zinc-100">
              状态页 ↗
            </a>
          </nav>
          <AuthNav />
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
      <footer className="mx-auto max-w-6xl px-4 pb-10 text-xs text-zinc-600">
        Server SSL · 服务器与 SSL 证书探针 · 延迟数据每 5 分钟更新
      </footer>
    </>
  );
}
