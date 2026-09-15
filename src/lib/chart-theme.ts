"use client";

import { useSyncExternalStore } from "react";

/**
 * 图表配色。
 *
 * recharts 的 `stroke`、`contentStyle` 这些属性只接受颜色字符串，拿不到 Tailwind 类名，
 * 所以配色仍然要以 JS 值的形式传进去。这里的做法是把值从 `globals.css` 的
 * `--chart-*` 变量里读出来，于是两套主题的图表配色和页面配色仍然只定义在一个文件里。
 *
 * 变量存的是空格分隔的 RGB 分量（和色阶变量同一种格式），读出来包一层 `rgb()`。
 */
export interface ChartTheme {
  axis: string;
  grid: string;
  tooltipBg: string;
  tooltipBorder: string;
  /** 数据线配色，依次对应 `--chart-series-1..4`。 */
  series: [string, string, string, string];
}

/**
 * 服务端渲染和变量读取失败时的回退值，与 `globals.css` 里 `:root` 的深色默认值一致。
 *
 * 图表组件在数据加载完成前渲染的是「加载中…」占位，所以服务端这一版配色不会被看到；
 * 真实值在 `useChartTheme()` 的 effect 里读取，不会造成水合不匹配。
 */
const FALLBACK: ChartTheme = {
  axis: "rgb(113 113 122)",
  grid: "rgb(39 39 42)",
  tooltipBg: "rgb(24 24 27)",
  tooltipBorder: "rgb(63 63 70)",
  series: ["rgb(52 211 153)", "rgb(96 165 250)", "rgb(251 191 36)", "rgb(167 139 250)"],
};

function readChartTheme(): ChartTheme {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string): string => {
    const raw = style.getPropertyValue(name).trim();
    return raw ? `rgb(${raw})` : fallback;
  };
  return {
    axis: read("--chart-axis", FALLBACK.axis),
    grid: read("--chart-grid", FALLBACK.grid),
    tooltipBg: read("--chart-tooltip-bg", FALLBACK.tooltipBg),
    tooltipBorder: read("--chart-tooltip-border", FALLBACK.tooltipBorder),
    series: [
      read("--chart-series-1", FALLBACK.series[0]),
      read("--chart-series-2", FALLBACK.series[1]),
      read("--chart-series-3", FALLBACK.series[2]),
      read("--chart-series-4", FALLBACK.series[3]),
    ],
  };
}

/**
 * 当前生效的 `data-theme` 值；`getSnapshot()` 必须返回稳定引用，否则
 * `useSyncExternalStore` 每次比较都判定「变了」，陷入无限重渲染。
 * 主题只有两套，按属性值缓存一份即可。
 */
let cached: { key: string; value: ChartTheme } | null = null;

function subscribe(onStoreChange: () => void): () => void {
  const observer = new MutationObserver(onStoreChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  return () => observer.disconnect();
}

function getSnapshot(): ChartTheme {
  const key = document.documentElement.getAttribute("data-theme") ?? "";
  if (cached?.key === key) return cached.value;
  const value = readChartTheme();
  cached = { key, value };
  return value;
}

function getServerSnapshot(): ChartTheme {
  return FALLBACK;
}

/**
 * 读取当前主题的图表配色，并在用户切换主题时重新读取。
 *
 * 订阅 `<html data-theme>` 而不是 `ThemeToggle` 的状态：主题是写在 DOM 上的全局状态，
 * 图表可能出现在组件树的任意位置，盯 DOM 不需要在中间层层传递，也能覆盖将来从别处
 * 改主题的情况。
 */
export function useChartTheme(): ChartTheme {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
