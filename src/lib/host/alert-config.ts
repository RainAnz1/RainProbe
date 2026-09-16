export type HostAlertMetricKind = "disk" | "mem" | "load";

export interface HostAlertThresholds {
  diskPct: number;
  memPct: number;
  loadRatio: number;
  sustainedMinutes: number;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function getHostAlertThresholds(): HostAlertThresholds {
  return {
    diskPct: clamp(parseFloat(process.env.HOST_ALERT_DISK_PCT || "90"), 50, 99),
    memPct: clamp(parseFloat(process.env.HOST_ALERT_MEM_PCT || "90"), 50, 99),
    loadRatio: clamp(parseFloat(process.env.HOST_ALERT_LOAD_RATIO || "2"), 1, 10),
    sustainedMinutes: clamp(parseInt(process.env.HOST_ALERT_SUSTAINED_MIN || "5", 10), 1, 30),
  };
}

export function hostAlertsDisabled(): boolean {
  return process.env.HOST_ALERT_ENABLED === "false";
}

export const METRIC_LABELS: Record<HostAlertMetricKind, string> = {
  disk: "磁盘使用率",
  mem: "内存使用率",
  load: "5 分钟负载",
};

export function formatMetricValue(kind: HostAlertMetricKind, value: number): string {
  if (kind === "load") return value.toFixed(2);
  return `${value.toFixed(1)}%`;
}

export function formatThreshold(kind: HostAlertMetricKind, threshold: number): string {
  if (kind === "load") return threshold.toFixed(1);
  return `${threshold}%`;
}
