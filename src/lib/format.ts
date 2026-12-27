// 时间统一显示为 Asia/Shanghai，保证服务端渲染与客户端水合结果一致
const DATE_OPTS: Intl.DateTimeFormatOptions = {
  timeZone: "Asia/Shanghai",
  hour12: false,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
};

export function formatDateTime(
  tsSec: number | null | undefined,
  { seconds = false }: { seconds?: boolean } = {},
): string {
  if (!tsSec) return "—";
  return new Date(tsSec * 1000).toLocaleString(
    "zh-CN",
    seconds ? { ...DATE_OPTS, second: "2-digit" } : DATE_OPTS,
  );
}

export function minuteToTime(value: number | null | undefined): string {
  if (value === null || value === undefined) return "";
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

/** datetime-local 不含时区。维护窗口的输入与面板显示统一用北京时间。 */
export function maintenanceInput(ts: number | null | undefined): string {
  return ts ? new Date((ts + 8 * 3600) * 1000).toISOString().slice(0, 16) : "";
}

export function maintenanceTimestamp(input: string, original?: number | null): number | null {
  if (!input) return null;
  // 编辑其他字段时保留通过 API 设置的秒数。
  if (original && maintenanceInput(original) === input) return original;
  return Date.parse(input + "+08:00") / 1000;
}

export function formatLatency(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "—";
  return `${ms} ms`;
}

export function formatUptime(pct: number | null | undefined): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return "—";
  if (pct > 0 && pct < 0.05) return pct < 0.01 ? "<0.01%" : `${pct.toFixed(2)}%`;
  if (pct >= 99.95 && pct < 100) return pct > 99.99 ? ">99.99%" : `${pct.toFixed(2)}%`;
  return `${pct.toFixed(1)}%`;
}

export function formatDuration(sec: number): string {
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h < 24) return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
  const d = Math.floor(h / 24);
  return `${d} 天 ${h % 24} 小时`;
}

export function formatRelative(tsSec: number | null | undefined, nowSec: number): string {
  if (!tsSec) return "—";
  const diff = nowSec - tsSec;
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  return `${Math.floor(diff / 86400)} 天前`;
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB"];

/** 二进制换算（1024），与 `df -h` / `free -h` 的显示口径一致。 */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${BYTE_UNITS[unit]}`;
}

export function formatBytesPerSec(bytesPerSec: number | null | undefined): string {
  if (bytesPerSec === null || bytesPerSec === undefined || !Number.isFinite(bytesPerSec)) {
    return "—";
  }
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatPercent(pct: number | null | undefined, decimals = 1): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return "—";
  return `${pct.toFixed(decimals)}%`;
}
