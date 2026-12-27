import { classifyProbeError, httpStatusFromError, PROBE_ERROR_KINDS, type ProbeErrorKind } from "@/lib/probes/probe-error";
import { RANGE_SECONDS, uptimeFromCounts, type ProbePoint, type RangeKey } from "@/lib/stats";

type Sample = ProbePoint & {
  revision: number;
  retryCount: number;
  errorKind: ProbeErrorKind | null;
  error: string | null;
};

type FailureCount = { count: number; lastAt: number };
type Period = {
  start: number;
  total: number;
  retried: number;
  failed: number;
  maxLatencyMs: number | null;
  maxLatencyAt: number | null;
};

function recordFailure<K>(counts: Map<K, FailureCount>, key: K, ts: number) {
  const failure = counts.get(key) ?? { count: 0, lastAt: ts };
  failure.count++;
  failure.lastAt = Math.max(failure.lastAt, ts);
  counts.set(key, failure);
}

function byFrequency(a: FailureCount, b: FailureCount) {
  return b.count - a.count || b.lastAt - a.lastAt;
}

/** 按原始轮次统计，不能从图表的分桶均值倒推分位数或重试情况。 */
export function probeQuality(points: Sample[], range: RangeKey, now: number, currentRevision: number) {
  const since = now - RANGE_SECONDS[range];
  // 滚动窗口分成 24 个小时、28 个 6 小时时段或 30 个 24 小时时段。
  const periodSeconds = range === "24h" ? 3600 : range === "7d" ? 21600 : 86400;
  const periods: Period[] = Array.from({ length: RANGE_SECONDS[range] / periodSeconds }, (_, index) => ({
    start: since + index * periodSeconds, total: 0, retried: 0, failed: 0,
    maxLatencyMs: null, maxLatencyAt: null,
  }));
  const errors = new Map<ProbeErrorKind, FailureCount>();
  const httpErrors = new Map<number, FailureCount>();
  const latencies: number[] = [];
  let sum = 0;
  let retried = 0;
  let failed = 0;
  let hasEarlierSettings = false;
  for (const point of points) {
    if (point.ts < since || point.ts > now) continue;
    if (point.revision !== currentRevision) hasEarlierSettings = true;
    // 与历史接口的闭区间一致，恰好位于 now 的样本归入最后一格。
    const period = periods[Math.min(periods.length - 1, Math.floor((point.ts - since) / periodSeconds))];
    period.total++;
    if (!point.ok) {
      period.failed++;
      failed++;
      const kind = point.errorKind && PROBE_ERROR_KINDS.includes(point.errorKind)
        ? point.errorKind : classifyProbeError(point.error);
      recordFailure(errors, kind, point.ts);
      // 重定向超限等没有响应码的异常只计入 HTTP 失败总数。
      if (kind === "http_status") {
        const status = httpStatusFromError(point.error);
        if (status !== null) recordFailure(httpErrors, status, point.ts);
      }
      continue;
    }
    if (point.retryCount > 0) {
      period.retried++;
      retried++;
    }
    if (point.latencyMs !== null) {
      latencies.push(point.latencyMs);
      sum += point.latencyMs;
      if (period.maxLatencyMs === null || point.latencyMs > period.maxLatencyMs ||
          (point.latencyMs === period.maxLatencyMs && point.ts > (period.maxLatencyAt ?? 0))) {
        period.maxLatencyMs = point.latencyMs;
        period.maxLatencyAt = point.ts;
      }
    }
  }
  const total = periods.reduce((count, period) => count + period.total, 0);
  const direct = total - failed - retried;
  latencies.sort((a, b) => a - b);
  const latencySamples = latencies.length;
  const middle = Math.floor(latencySamples / 2);
  const p50Ms = !latencySamples ? null : latencySamples % 2 ? latencies[middle]
    : (latencies[middle - 1] + latencies[middle]) / 2;
  const slowest = periods.reduce((a, b) => (a.maxLatencyMs ?? -1) > (b.maxLatencyMs ?? -1) ? a : b);
  return {
    total, direct, retried, failed, firstTryPct: uptimeFromCounts(direct, total),
    latencySamples, avgLatencyMs: latencySamples ? Math.round(sum / latencySamples) : null,
    p50Ms, p95Ms: latencies[Math.ceil(latencySamples * 95 / 100) - 1] ?? null,
    maxLatencyMs: slowest.maxLatencyMs, maxLatencyAt: slowest.maxLatencyAt,
    failures: [...errors].map(([kind, counts]) => ({ kind, ...counts })).sort(byFrequency),
    httpFailures: [...httpErrors].map(([status, counts]) => ({ status, ...counts })).sort(byFrequency),
    hasEarlierSettings, periodSeconds, periods,
  };
}

export type ProbeQuality = ReturnType<typeof probeQuality>;
