/**
 * 主题（深色 / 浅色）的共享定义。
 *
 * 两套配色本身不在这里，而在 `src/app/globals.css`：`tailwind.config.ts` 把
 * zinc/emerald/red/amber/sky 五套色阶指向 CSS 变量，切主题只是换一组变量值，
 * 因此组件里的类名两套主题通用，不需要写 `dark:` 变体。这个文件只负责
 * 「当前选的是哪套」这件事，供根布局的防闪脚本和 `ThemeToggle` 共用同一套常量。
 */

export type Theme = "dark" | "light";

/** localStorage 键名。防闪脚本是手写字符串，改这里必须同步改 `THEME_INIT_SCRIPT`。 */
export const THEME_STORAGE_KEY = "server-ssl-theme";

/** 没有存过选择时的回退主题。脚本里 `matchMedia` 不可用时也用它。 */
export const DEFAULT_THEME: Theme = "dark";

export function isTheme(value: unknown): value is Theme {
  return value === "dark" || value === "light";
}

/**
 * 在页面绘制前同步跑的内联脚本，用来消除主题闪烁（FOUC）。
 *
 * 必须是同步的内联脚本、放在 `<head>` 里：`<html>` 的 `data-theme` 要在浏览器
 * 第一次绘制之前就位。放进 React 的 `useEffect` 会晚一帧——深色偏好的用户
 * 每次导航都会先看到一闪而过的白屏。
 *
 * 没有存过选择时跟随系统 `prefers-color-scheme`；`localStorage` 被隐私模式或
 * 三方 Cookie 策略禁用时整段吞掉异常，退回 CSS 里 `:root` 的深色默认值。
 */
export const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem("server-ssl-theme");if(t!=="light"&&t!=="dark"){t=window.matchMedia&&window.matchMedia("(prefers-color-scheme: light)").matches?"light":"dark";}document.documentElement.setAttribute("data-theme",t);}catch(e){}})();`;
