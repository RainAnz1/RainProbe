import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bucketHostMetricSeries,
  bucketProbeSeries,
  parseRange,
  uptimePct,
  type HostMetricPoint,
} from "@/lib/stats";

test("bucketProbeSeries: 同桶取平均，失败点计入 failCount", () => {
  const out = bucketProbeSeries(
    [
      { ts: 100, ok: true, latencyMs: 20 },
      { ts: 150, ok: true, latencyMs: 30 },
      { ts: 400, ok: false, latencyMs: null },
    ],
    300,
  );
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { ts: 0, latencyMs: 25, okCount: 2, failCount: 0 });
  assert.deepEqual(out[1], { ts: 300, latencyMs: null, okCount: 0, failCount: 1 });
});

test("bucketProbeSeries: bucketSec<=1 不分桶", () => {
  const out = bucketProbeSeries([{ ts: 5, ok: true, latencyMs: 10 }], 1);
  assert.deepEqual(out, [{ ts: 5, latencyMs: 10, okCount: 1, failCount: 0 }]);
});

test("bucketProbeSeries: 桶按时间升序", () => {
  const out = bucketProbeSeries(
    [
      { ts: 700, ok: true, latencyMs: 10 },
      { ts: 100, ok: true, latencyMs: 20 },
    ],
    300,
  );
  assert.equal(out[0].ts, 0);
  assert.equal(out[1].ts, 600);
});

test("uptimePct: 保留一位小数", () => {
  assert.equal(
    uptimePct([
      { ts: 1, ok: true, latencyMs: 1 },
      { ts: 2, ok: false, latencyMs: null },
      { ts: 3, ok: true, latencyMs: 2 },
    ]),
    66.7,
  );
  assert.equal(uptimePct([]), null);
  assert.equal(uptimePct([{ ts: 1, ok: true, latencyMs: 1 }]), 100);
});

test("parseRange: 非法值回退 24h", () => {
  assert.equal(parseRange("7d"), "7d");
  assert.equal(parseRange("30d"), "30d");
  assert.equal(parseRange("junk"), "24h");
  assert.equal(parseRange(null), "24h");
});

function hostPoint(ts: number, over: Partial<HostMetricPoint> = {}): HostMetricPoint {
  return {
    ts,
    cpuPct: null,
    memUsedPct: null,
    diskMaxUsedPct: null,
    load1: null,
    netRxBytesPerSec: null,
    netTxBytesPerSec: null,
    ...over,
  };
}

test("bucketHostMetricSeries: 同桶取平均并按时间升序", () => {
  const out = bucketHostMetricSeries(
    [
      hostPoint(700, { cpuPct: 80, memUsedPct: 50, load1: 2 }),
      hostPoint(100, { cpuPct: 10, memUsedPct: 40, load1: 1 }),
      hostPoint(200, { cpuPct: 30, memUsedPct: 60, load1: 3 }),
    ],
    300,
  );
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((b) => b.ts), [0, 600]);
  assert.equal(out[0].cpuPct, 20);
  assert.equal(out[0].memUsedPct, 50);
  assert.equal(out[0].load1, 2);
  assert.equal(out[0].sampleCount, 2);
  assert.equal(out[1].cpuPct, 80);
});

test("bucketHostMetricSeries: 桶内全为 null 时产出 null 而不是 0", () => {
  const out = bucketHostMetricSeries(
    [hostPoint(10, { memUsedPct: 42 }), hostPoint(20, { memUsedPct: 44 })],
    300,
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].cpuPct, null, "「Agent 没数据」不能画成「CPU 空闲」");
  assert.notEqual(out[0].cpuPct, 0);
  assert.equal(out[0].cpuPctMax, null);
  assert.equal(out[0].load1, null);
  assert.equal(out[0].netRxBytesPerSec, null);
  // 同一个桶里有数据的字段照常聚合
  assert.equal(out[0].memUsedPct, 43);
  assert.equal(out[0].sampleCount, 2);
});

test("bucketHostMetricSeries: 部分 null 只平均有值的样本", () => {
  const out = bucketHostMetricSeries(
    [hostPoint(10, { cpuPct: 60 }), hostPoint(20), hostPoint(30, { cpuPct: 20 })],
    300,
  );
  // 三个采样点里只有两个有 CPU，均值是 40 而不是 26.67
  assert.equal(out[0].cpuPct, 40);
  assert.equal(out[0].sampleCount, 3);
});

test("bucketHostMetricSeries: cpuPctMax 保留桶内尖峰", () => {
  const out = bucketHostMetricSeries(
    [
      hostPoint(10, { cpuPct: 5, memUsedPct: 10 }),
      hostPoint(20, { cpuPct: 100, memUsedPct: 90 }),
      hostPoint(30, { cpuPct: 5, memUsedPct: 10 }),
    ],
    1800,
  );
  assert.equal(out[0].cpuPctMax, 100, "均值会抹平尖峰，峰值列必须单独留着");
  assert.equal(out[0].memUsedPctMax, 90);
  assert.ok(out[0].cpuPct !== null && out[0].cpuPct < 40);
});

test("bucketHostMetricSeries: 空输入返回空数组", () => {
  assert.deepEqual(bucketHostMetricSeries([], 300), []);
});
