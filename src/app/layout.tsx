import type { Metadata, Viewport } from "next";
import { THEME_INIT_SCRIPT } from "@/lib/theme";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Server SSL 探针", template: "%s · Server SSL" },
  description: "服务器可用性、SSL 证书有效期、被墙状态与三网延迟监控",
};

// 服务端不知道访问者选了哪套主题，所以按系统偏好给两个候选值；用户手动切换后，
// `ThemeToggle` 会补一个无媒体查询的 meta 覆盖它们。两个颜色对应两套 `--zinc-950`。
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#09090b" },
    { media: "(prefers-color-scheme: light)", color: "#f4f4f5" },
  ],
};

/**
 * 根布局只提供文档骨架和全局样式。
 *
 * 管理界面的导航栏在 `(dashboard)` 分组布局里，公开状态页 `/status` 不在该分组内，
 * 因此不会渲染备份、安全等管理入口。
 */
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    // suppressHydrationWarning：下面的脚本会在水合前改写 `data-theme`，
    // 服务端渲染出的 <html> 必然没有这个属性，这里的差异是预期内的。
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        {/* 必须同步、必须在 <head> 里，晚一帧就会闪一下白屏，理由见 lib/theme.ts。 */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen">{children}</body>
    </html>
  );
}
