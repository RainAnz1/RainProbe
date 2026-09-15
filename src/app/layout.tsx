import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Server SSL 探针", template: "%s · Server SSL" },
  description: "服务器可用性、SSL 证书有效期、被墙状态与三网延迟监控",
};

export const viewport: Viewport = { themeColor: "#09090b" };

/**
 * 根布局只提供文档骨架和全局样式。
 *
 * 管理界面的导航栏在 `(dashboard)` 分组布局里，公开状态页 `/status` 不在该分组内，
 * 因此不会渲染备份、安全等管理入口。
 */
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body className="min-h-screen">{children}</body>
    </html>
  );
}
