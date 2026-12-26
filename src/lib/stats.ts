export type ProbePoint = { ts: number; ok: boolean; latencyMs: number | null };
export type BucketPoint = { ts: number; latencyMs: number | null; okCount: number; failCount: number };

export const RANGES = ["24h", "7d", "30d"] as const;
export type RangeKey = (typeof RANGES)[number];

export const RANGE_SECONDS: Record<RangeKey, number> = {
  "24h": 86_400,
  "7d": 604_800,
  "30d": 2_592_000,
};

export function parseRange(value: string | null): RangeKey {
  return (RANGES as readonly string[]).includes(value ?? "") ? (value as RangeKey) : "24h";
}

/** 大时间范围下把原始探测点聚合成桶，控制返回给图表的点数 */
export function bucketSecondsFor(range: RangeKey): number {
  if (range === "24h") return 300;
  if (range === "7d") return 1800;
  return 3600;
}

export function bucketProbeSeries(points: ProbePoint[], bucketSec: number): BucketPoint[] {
  interface Acc {
    ts: number;
    latencySum: number;
    latencyCount: number;
    okCount: number;
    failCount: number;
  }
  const map = new Map<number, Acc>();
  for (const p of points) {
    const key = bucketSec <= 1 ? p.ts : Math.floor(p.ts / bucketSec) * bucketSec;
    let acc = map.get(key);
    if (!acc) {
      acc = { ts: key, latencySum: 0, latencyCount: 0, okCount: 0, failCount: 0 };
      map.set(key, acc);
    }
    if (p.ok) {
      acc.okCount += 1;
      if (p.latencyMs !== null) {
        acc.latencySum += p.latencyMs;
        acc.latencyCount++;
      }
    } else {
      acc.failCount += 1;
    }
  }
  return [...map.values()]
    .sort((a, b) => a.ts - b.ts)
    .map((acc) => ({
      ts: acc.ts,
      latencyMs: acc.latencyCount ? Math.round(acc.latencySum / acc.latencyCount) : null,
      okCount: acc.okCount,
      failCount: acc.failCount,
    }));
}

/** 图表用空值断线，不把未采样的区间计为失败。桶内时间未知，按两桶之间最短可能的间隔判断。 */
export function withProbeGaps(series: BucketPoint[], bucketSec: number, intervalMinutes: number): BucketPoint[] {
  const plot: BucketPoint[] = [];
  for (const point of series) {
    const previous = plot.at(-1);
    if (previous && previous.latencyMs !== null && point.latencyMs !== null &&
        point.ts - previous.ts - bucketSec >= intervalMinutes * 180) {
      plot.push({ ts: previous.ts + bucketSec, latencyMs: null, okCount: 0, failCount: 0 });
    }
    plot.push(point);
  }
  return plot;
}

/** 断线、失败或区间边界之间的单个样本无法画成线段。 */
export function isIsolatedLatencyPoint(plot: BucketPoint[], index: number): boolean {
  return plot[index]?.latencyMs != null &&
    plot[index - 1]?.latencyMs == null && plot[index + 1]?.latencyMs == null;
}

export function uptimeFromCounts(ok: number, total: number): number | null {
  if (total <= 0) return null;
  const ratio = ok / total;
  const rounded = Math.round(ratio * 1000) / 10;
  // 少量成功或失败不能被舍入成全失败或全成功，保留原值交给界面格式化。
  return rounded === 0 || rounded === 100 ? ratio * 100 : rounded;
}

export function uptimePct(points: ProbePoint[]): number | null {
  const ok = points.reduce((s, p) => s + (p.ok ? 1 : 0), 0);
  return uptimeFromCounts(ok, points.length);
}
