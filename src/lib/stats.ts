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

// ---------------------------------------------------------------------------
// 主机指标
// ---------------------------------------------------------------------------

export interface HostMetricPoint {
  ts: number;
  cpuPct: number | null;
  memUsedPct: number | null;
  diskMaxUsedPct: number | null;
  load1: number | null;
  netRxBytesPerSec: number | null;
  netTxBytesPerSec: number | null;
}

export interface HostMetricBucket extends HostMetricPoint {
  /** 桶内峰值，避免半小时均值把 100% 的尖峰抹平 */
  cpuPctMax: number | null;
  memUsedPctMax: number | null;
  sampleCount: number;
}

/** 平均非 null 值；一个都没有时返回 null——桶内全空必须和「机器很闲」区分开。 */
function avgOrNull(values: number[], decimals = 2): number | null {
  if (values.length === 0) return null;
  const factor = 10 ** decimals;
  return Math.round((values.reduce((s, v) => s + v, 0) / values.length) * factor) / factor;
}

function maxOrNull(values: number[]): number | null {
  return values.length === 0 ? null : Math.max(...values);
}

/**
 * 与 `bucketProbeSeries` 同口径：逐字段只平均**非 null** 值，桶内该字段全为 null 时
 * 产出 `null` 而不是 `0`。30 分钟一个桶的时候，「Agent 离线」和「CPU 空闲」
 * 在图上绝不能长得一样。
 */
export function bucketHostMetricSeries(
  points: HostMetricPoint[],
  bucketSec: number,
): HostMetricBucket[] {
  type Field = Exclude<keyof HostMetricPoint, "ts">;
  const FIELDS: Field[] = [
    "cpuPct",
    "memUsedPct",
    "diskMaxUsedPct",
    "load1",
    "netRxBytesPerSec",
    "netTxBytesPerSec",
  ];

  interface Acc {
    ts: number;
    sampleCount: number;
    values: Record<Field, number[]>;
  }
  const map = new Map<number, Acc>();
  for (const p of points) {
    const key = bucketSec <= 1 ? p.ts : Math.floor(p.ts / bucketSec) * bucketSec;
    let acc = map.get(key);
    if (!acc) {
      acc = {
        ts: key,
        sampleCount: 0,
        values: {
          cpuPct: [],
          memUsedPct: [],
          diskMaxUsedPct: [],
          load1: [],
          netRxBytesPerSec: [],
          netTxBytesPerSec: [],
        },
      };
      map.set(key, acc);
    }
    acc.sampleCount += 1;
    for (const field of FIELDS) {
      const value = p[field];
      if (value !== null && Number.isFinite(value)) acc.values[field].push(value);
    }
  }

  return [...map.values()]
    .sort((a, b) => a.ts - b.ts)
    .map((acc) => ({
      ts: acc.ts,
      sampleCount: acc.sampleCount,
      cpuPct: avgOrNull(acc.values.cpuPct, 1),
      cpuPctMax: maxOrNull(acc.values.cpuPct),
      memUsedPct: avgOrNull(acc.values.memUsedPct, 1),
      memUsedPctMax: maxOrNull(acc.values.memUsedPct),
      diskMaxUsedPct: avgOrNull(acc.values.diskMaxUsedPct, 1),
      load1: avgOrNull(acc.values.load1, 2),
      netRxBytesPerSec: avgOrNull(acc.values.netRxBytesPerSec, 0),
      netTxBytesPerSec: avgOrNull(acc.values.netTxBytesPerSec, 0),
    }));
}
