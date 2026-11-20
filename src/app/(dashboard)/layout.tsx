import Link from "next/link";
import { AuthNav } from "@/components/AuthNav";
import { ThemeToggle } from "@/components/ThemeToggle";

/** 管理界面布局：顶部导航、内容区和页脚。公开状态页不使用该布局。 */
export default function DashboardLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <>
      <header className="sticky top-0 z-10 border-b border-zinc-800/80 bg-zinc-950/80 backdrop-blur">
        <div className="mx-auto flex min-h-14 max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2">
          <Link href="/" className="flex items-center gap-2 text-sm font-semibold tracking-wide">
            <svg width="20" height="20" viewBox="0 0 64 64" aria-hidden="true">
              {/* 用 Tailwind 的 fill/stroke 工具类而不是写死十六进制：它们同样走
                  色阶 CSS 变量，浅色主题下才不会变成白底上的白方块。 */}
              <rect width="64" height="64" rx="14" className="fill-zinc-800" />
              <path
                d="M10 34h10l6-14 10 24 6-10h12"
                className="stroke-emerald-400"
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
              告警设置
            </Link>
            <Link href="/tags" className="hover:text-zinc-100">
              标签管理
            </Link>
            <Link href="/nodes" className="hover:text-zinc-100">
              探测节点
            </Link>
            <Link href="/backups" className="hover:text-zinc-100">
              备份
            </Link>
            <Link href="/system" className="hover:text-zinc-100">
              系统
            </Link>
            <a href="/status" target="_blank" rel="noopener" className="hover:text-zinc-100">
              状态页 ↗
            </a>
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <ThemeToggle />
            <AuthNav />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
      <footer className="mx-auto max-w-6xl px-4 pb-10 text-xs text-zinc-600">
        Server SSL · 服务器与 SSL 证书探针 · 延迟数据每 5 分钟更新
      </footer>
    </>
  );
}
