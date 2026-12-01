import type { Metadata, Viewport } from "next";
import { THEME_INIT_SCRIPT } from "@/lib/theme";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "RainProbe · 服务器与证书监控", template: "%s · RainProbe" },
  description: "自托管的多协议服务器可用性、延迟与 SSL/TLS 证书实时监控面板",
};

// 服务端不知道访问者选了哪套主题，所以按系统偏好给两个候选值；用户手动切换后，
// `ThemeToggle` 会补一个无媒体查询的 meta 覆盖它们。两个颜色对应两套 `--zinc-950`。
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#09090b" },
    { media: "(prefers-color-scheme: light)", color: "#f4f4f5" },
  ],
};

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
