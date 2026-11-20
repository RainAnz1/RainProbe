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
    latencies: number[];
    okCount: number;
    failCount: number;
  }
  const map = new Map<number, Acc>();
  for (const p of points) {
    const key = bucketSec <= 1 ? p.ts : Math.floor(p.ts / bucketSec) * bucketSec;
    let acc = map.get(key);
    if (!acc) {
      acc = { ts: key, latencies: [], okCount: 0, failCount: 0 };
      map.set(key, acc);
    }
    if (p.ok) {
      acc.okCount += 1;
      if (p.latencyMs !== null) acc.latencies.push(p.latencyMs);
    } else {
      acc.failCount += 1;
    }
  }
  return [...map.values()]
    .sort((a, b) => a.ts - b.ts)
    .map((acc) => ({
      ts: acc.ts,
      latencyMs: acc.latencies.length
        ? Math.round(acc.latencies.reduce((s, v) => s + v, 0) / acc.latencies.length)
        : null,
      okCount: acc.okCount,
      failCount: acc.failCount,
    }));
}

export function uptimePct(points: ProbePoint[]): number | null {
  if (points.length === 0) return null;
  const ok = points.reduce((s, p) => s + (p.ok ? 1 : 0), 0);
  return Math.round((ok / points.length) * 1000) / 10;
}
