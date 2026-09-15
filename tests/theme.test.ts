import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_THEME, isTheme, THEME_INIT_SCRIPT, THEME_STORAGE_KEY } from "@/lib/theme";

const ROOT = path.join(import.meta.dirname, "..");
const GLOBALS_CSS = readFileSync(path.join(ROOT, "src/app/globals.css"), "utf8");
const TAILWIND_CONFIG = readFileSync(path.join(ROOT, "tailwind.config.ts"), "utf8");

/** 取 `:root { ... }` / `:root[data-theme="light"] { ... }` 里的声明文本。 */
function paletteBlock(selector: string): string {
  const start = GLOBALS_CSS.indexOf(selector);
  assert.notEqual(start, -1, `globals.css 里找不到选择器 ${selector}`);
  const open = GLOBALS_CSS.indexOf("{", start);
  const close = GLOBALS_CSS.indexOf("\n  }", open);
  assert.ok(open !== -1 && close > open, `无法界定 ${selector} 的声明块`);
  return GLOBALS_CSS.slice(open, close);
}

const DARK = paletteBlock(":root {");
const LIGHT = paletteBlock(':root[data-theme="light"]');

/** 从 tailwind.config.ts 里解析出被改写成 CSS 变量的色阶名。 */
function overriddenRamps(): string[] {
  const names = [...TAILWIND_CONFIG.matchAll(/cssVarRamp\("([a-z]+)"\)/g)].map((m) => m[1]);
  assert.ok(names.length > 0, "tailwind.config.ts 里没解析到 cssVarRamp() 调用");
  return names;
}

function steps(): number[] {
  const line = TAILWIND_CONFIG.match(/const STEPS = \[([^\]]+)\]/);
  assert.ok(line, "tailwind.config.ts 里没解析到 STEPS");
  return line[1].split(",").map((s) => Number(s.trim()));
}

/**
 * 这是整套主题方案的承重测试。
 *
 * `tailwind.config.ts` 把色阶指向 `rgb(var(--x-N) / <alpha-value>)`，变量缺失时
 * 生成的不是回退色而是**无效的 CSS 声明**——`bg-zinc-900` 会直接不生效，编译、
 * 类型检查和 lint 全都发现不了，只有肉眼看页面才知道。所以每新增一档色阶，
 * 两套调色板都必须同时补上变量值，由这条测试守住。
 */
test("两套调色板覆盖 tailwind 改写的每一档色阶", () => {
  for (const ramp of overriddenRamps()) {
    for (const step of steps()) {
      const name = `--${ramp}-${step}:`;
      assert.ok(DARK.includes(name), `深色调色板缺少 ${name}`);
      assert.ok(LIGHT.includes(name), `浅色调色板缺少 ${name}`);
    }
  }
});

test("图表变量在两套调色板里都有定义", () => {
  const vars = [
    "--chart-axis",
    "--chart-grid",
    "--chart-tooltip-bg",
    "--chart-tooltip-border",
    "--chart-series-1",
    "--chart-series-2",
    "--chart-series-3",
    "--chart-series-4",
  ];
  for (const name of vars) {
    assert.ok(DARK.includes(`${name}:`), `深色调色板缺少 ${name}`);
    assert.ok(LIGHT.includes(`${name}:`), `浅色调色板缺少 ${name}`);
  }
});

test("色阶变量存的是 RGB 分量而不是十六进制", () => {
  // `<alpha-value>` 要拼进 `rgb()` 才能让 `bg-zinc-900/60` 这类透明度修饰符继续生效，
  // 写成 `#18181b` 会让所有带透明度的类名失效。
  for (const block of [DARK, LIGHT]) {
    const values = [...block.matchAll(/--(?:zinc|emerald|red|amber|sky)-\d+:\s*([^;]+);/g)];
    assert.ok(values.length > 0);
    for (const [, value] of values) {
      assert.match(value.trim(), /^\d{1,3} \d{1,3} \d{1,3}$/, `变量值格式不对：${value}`);
    }
  }
});

test("两套调色板的浅色不能和深色完全一样", () => {
  // 防止有人复制粘贴后忘了改值。
  assert.notEqual(LIGHT.replace(/\s+/g, ""), DARK.replace(/\s+/g, ""));
});

test("防闪脚本和 ThemeToggle 用同一个 localStorage 键", () => {
  // 脚本是内联字符串，键名只能手写；写歪了就会出现「切换生效、刷新后回退」。
  assert.ok(THEME_INIT_SCRIPT.includes(`"${THEME_STORAGE_KEY}"`));
});

test("防闪脚本只认两个合法值并且吞掉异常", () => {
  assert.ok(THEME_INIT_SCRIPT.includes('t!=="light"&&t!=="dark"'));
  // localStorage 在隐私模式下会抛，整段必须被 try/catch 包住，否则首屏脚本报错。
  assert.ok(THEME_INIT_SCRIPT.includes("try{") && THEME_INIT_SCRIPT.includes("catch(e){}"));
  assert.ok(THEME_INIT_SCRIPT.includes("prefers-color-scheme: light"));
});

test("isTheme 只接受两个合法值", () => {
  assert.equal(isTheme("dark"), true);
  assert.equal(isTheme("light"), true);
  assert.equal(isTheme("Light"), false);
  assert.equal(isTheme(null), false);
  assert.equal(isTheme(undefined), false);
  assert.equal(isTheme(""), false);
  assert.equal(isTheme(DEFAULT_THEME), true);
});
