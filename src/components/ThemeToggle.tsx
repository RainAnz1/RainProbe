"use client";

import { useSyncExternalStore } from "react";
import { DEFAULT_THEME, isTheme, THEME_STORAGE_KEY, type Theme } from "@/lib/theme";

/** 移动端浏览器地址栏底色。和 `globals.css` 里两套 `--zinc-950` 保持一致。 */
const THEME_COLOR: Record<Theme, string> = { dark: "#09090b", light: "#f4f4f5" };

/**
 * 当前主题的唯一真相是 `<html data-theme>`——`<head>` 里的防闪脚本在水合之前就把它写好了。
 * 所以这里不另存一份 React state，直接把那个属性当外部 store 订阅：读用 `getSnapshot`，
 * 变更由 `MutationObserver` 通知。`useState` + `useEffect` 同步 setState 的写法会多一轮
 * 级联渲染，也会和这个 DOM 真相产生第二个可能不一致的副本。
 */
function subscribe(onStoreChange: () => void): () => void {
  const observer = new MutationObserver(onStoreChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  return () => observer.disconnect();
}

function getSnapshot(): Theme {
  const current = document.documentElement.getAttribute("data-theme");
  return isTheme(current) ? current : DEFAULT_THEME;
}

/** 服务端渲染时无从得知访问者选了哪套，返回 null 让按钮先渲染成占位。 */
function getServerSnapshot(): Theme | null {
  return null;
}

function applyTheme(theme: Theme) {
  document.documentElement.setAttribute("data-theme", theme);
  // 根布局按 `prefers-color-scheme` 渲染了两个 <meta name="theme-color">。用户手动选了
  // 与系统相反的主题后，这两个媒体查询就不再成立，移动端会留下配色不符的地址栏。
  // 这里换成一个无媒体查询的 meta，优先级压过前两个。
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]:not([media])');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.appendChild(meta);
  }
  meta.content = THEME_COLOR[theme];
}

/**
 * 深色 / 浅色切换按钮。
 *
 * 首屏（服务端渲染和水合那一帧）故意不画图标：真实主题只有浏览器知道，服务端猜一个
 * 再于客户端纠正会触发水合不匹配。占位和图标等宽，不会让导航栏抖动。
 */
export function ThemeToggle() {
  const theme = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  const toggle = () => {
    const next: Theme = theme === "light" ? "dark" : "light";
    applyTheme(next);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // 隐私模式下写不进去：本次会话仍然生效，只是刷新后回到跟随系统。
    }
  };

  const toLight = theme === "dark";
  const label = theme === null ? "切换主题" : toLight ? "切换到浅色主题" : "切换到深色主题";

  return (
    <button
      type="button"
      onClick={toggle}
      // 主题未知时禁用，避免点一下切到跟当前显示相反的方向。
      disabled={theme === null}
      className="rounded-md border border-zinc-700 p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
      aria-label={label}
      title={label}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {theme === null ? null : toLight ? (
          // 当前深色，按钮通向浅色：画太阳。
          <>
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
          </>
        ) : (
          // 当前浅色，按钮通向深色：画月亮。
          <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
        )}
      </svg>
    </button>
  );
}
