import type { Config } from "tailwindcss";

const STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;

/**
 * 把一套色阶指向 CSS 变量，而不是写死十六进制值。
 *
 * 这样 `bg-zinc-900`、`text-zinc-500` 这类既有类名一个都不用改，
 * 换主题时只需要在 `globals.css` 里换一组变量值——两套配色因此只存在于一个文件里，
 * 后加的组件也不可能漏掉浅色适配。
 *
 * 变量存的是空格分隔的 RGB 分量而不是 `rgb(...)`，因为 Tailwind 的 `<alpha-value>`
 * 占位符要拼进 `rgb()` 里才能让 `bg-zinc-900/60` 这种透明度修饰符继续生效。
 */
function cssVarRamp(name: string): Record<string, string> {
  return Object.fromEntries(
    STEPS.map((step) => [step, `rgb(var(--${name}-${step}) / <alpha-value>)`]),
  );
}

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        zinc: cssVarRamp("zinc"),
        emerald: cssVarRamp("emerald"),
        red: cssVarRamp("red"),
        amber: cssVarRamp("amber"),
        sky: cssVarRamp("sky"),
      },
    },
  },
  plugins: [],
};

export default config;
