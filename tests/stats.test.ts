import assert from "node:assert/strict";
import { test } from "node:test";
import { probeQuality } from "@/lib/probe-quality";
import {
  bucketProbeSeries,
  isIsolatedLatencyPoint,
  parseRange,
  uptimeFromCounts,
  uptimePct,
  withProbeGaps,
} from "@/lib/stats";

const qualityNow = 1_800_000_000;
const clean = {
  ts: qualityNow, revision: 2, ok: true, retryCount: 0, latencyMs: 0, errorKind: null, error: null,
};

test("服务质量按原始轮次区分重试和失败，P95 不取分桶平均值", () => {
  const samples = Array.from({ length: 20 }, (_, latencyMs) => ({ ...clean, latencyMs }));
  const quality = probeQuality([
    ...samples.reverse(),
    { ...clean, retryCount: 3, latencyMs: null },
    { ...clean, ok: false, retryCount: 2, latencyMs: 9999, error: "HTTP 503" },
    { ...clean, ok: false, ts: qualityNow - 60, errorKind: "http_status" },
    { ...clean, ok: false, ts: qualityNow - 3601, error: "getaddrinfo ENOTFOUND internal.test" },
  ], "24h", qualityNow, 2);
  assert.deepEqual([quality.total, quality.direct, quality.retried, quality.failed], [24, 20, 1, 3]);
  assert.equal(quality.firstTryPct, 83.3);
  assert.deepEqual([quality.latencySamples, quality.avgLatencyMs, quality.p50Ms, quality.p95Ms, quality.maxLatencyMs],
    [20, 10, 9.5, 18, 19]);
  assert.deepEqual(quality.failures, [
    { kind: "http_status", count: 2, lastAt: qualityNow },
    { kind: "dns", count: 1, lastAt: qualityNow - 3601 },
  ]);
  assert.deepEqual(quality.httpFailures, [{ status: 503, count: 1, lastAt: qualityNow }]);
  assert.equal(quality.hasEarlierSettings, false);
  assert.doesNotMatch(JSON.stringify(quality), /internal\.test/);
});

test("HTTP 状态码按失败轮次和最近出现时间排序，重定向超限只计入分类汇总", () => {
  const http = { ...clean, ok: false, errorKind: "http_status" as const };
  const quality = probeQuality([
    { ...http, ts: qualityNow - 60, error: "HTTP 503（期望 200-399）", retryCount: 3 },
    { ...http, ts: qualityNow - 3601, errorKind: null, error: "HTTP 503" },
    { ...http, ts: qualityNow - 30, error: "HTTP 429" },
    { ...http, ts: qualityNow - 10, error: "HTTP 200（期望 204-204）" },
    { ...http, error: "HTTP 重定向次数超过 5 次" },
    { ...http, errorKind: "timeout", error: "HTTP 504" },
    { ...http, ok: true, error: "HTTP 404" },
  ], "24h", qualityNow, 2);
  assert.deepEqual(quality.failures, [
    { kind: "http_status", count: 5, lastAt: qualityNow },
    { kind: "timeout", count: 1, lastAt: qualityNow },
  ]);
  assert.deepEqual(quality.httpFailures, [
    { status: 503, count: 2, lastAt: qualityNow - 60 },
    { status: 200, count: 1, lastAt: qualityNow - 10 },
    { status: 429, count: 1, lastAt: qualityNow - 30 },
  ]);
  assert.equal(quality.periods.at(-2)?.failed, 1);
  assert.equal(quality.periods.at(-1)?.failed, 5);
});

test("服务质量按滚动窗口分段，起止样本各算一次，缺口留空", () => {
  for (const [range, count, seconds] of [["24h", 24, 3600], ["7d", 28, 21600], ["30d", 30, 86400]] as const) {
    const start = qualityNow - count * seconds;
    const quality = probeQuality([
      { ...clean, ts: start - 1 }, { ...clean, ts: start, revision: 1 },
      { ...clean, ts: start + seconds, retryCount: 1 }, { ...clean, ok: false },
      { ...clean, ts: qualityNow + 1 },
    ], range, qualityNow, 2);
    assert.equal(quality.hasEarlierSettings, true);
    assert.equal(quality.periods.length, count);
    assert.equal(quality.total, 3);
    assert.deepEqual(quality.periods[0], { start, total: 1, retried: 0, failed: 0, maxLatencyMs: 0, maxLatencyAt: start });
    assert.equal(quality.periods[1].retried, 1);
    assert.equal(quality.periods[2].total, 0);
    assert.equal(quality.periods.at(-1)?.failed, 1);
    assert.equal(quality.periods.at(-1)?.maxLatencyAt, null);
    assert.equal(quality.maxLatencyAt, start + seconds);
  }
});

test("最慢探测只使用成功样本，同值取最近一次，保留各时段的峰值时间", () => {
  const quality = probeQuality([
    { ...clean, ts: qualityNow - 100, latencyMs: 1500 },
    { ...clean, ts: qualityNow - 200, latencyMs: 1500 },
    { ...clean, ts: qualityNow - 3601, latencyMs: 300 },
    { ...clean, latencyMs: 8000, ok: false },
  ], "24h", qualityNow, 2);
  assert.equal(quality.maxLatencyMs, 1500);
  assert.equal(quality.maxLatencyAt, qualityNow - 100);
  assert.equal(quality.periods.at(-2)?.maxLatencyMs, 300);
});

test("区分没有记录、全部失败、重试后成功和实际零毫秒", () => {
  const empty = probeQuality([], "24h", qualityNow, 2);
  const failed = probeQuality([{ ...clean, ok: false }], "24h", qualityNow, 2);
  const retry = probeQuality([{ ...clean, retryCount: 1 }], "24h", qualityNow, 2);
  assert.deepEqual([empty.firstTryPct, empty.p95Ms], [null, null]);
  assert.deepEqual([failed.firstTryPct, failed.avgLatencyMs, failed.p50Ms, failed.maxLatencyMs], [0, null, null, null]);
  assert.deepEqual([retry.firstTryPct, retry.failed, retry.p50Ms, retry.p95Ms], [0, 0, 0, 0]);
});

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

test("bucketProbeSeries: 成功但未记录延迟的探测仍计入成功次数", () => {
  const series = bucketProbeSeries([
    { ts: 100, ok: true, latencyMs: null },
    { ts: 110, ok: false, latencyMs: 150 },
  ], 300);
  assert.deepEqual(series, [{ ts: 0, latencyMs: null, okCount: 1, failCount: 1 }]);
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

test("延迟图只对明确超过三个周期的缺口断线，保留低频采样和真实失败次数", () => {
  const point = { ts: 0, latencyMs: 20, okCount: 1, failCount: 0 };
  const series = [point, { ...point, ts: 900 }, { ...point, ts: 2100 }];
  const plot = withProbeGaps(series, 300, 5);
  assert.deepEqual(plot, [
    series[0], series[1], { ts: 1200, latencyMs: null, okCount: 0, failCount: 0 }, series[2],
  ]);
  assert.deepEqual(withProbeGaps(series, 300, 60), series);
  const failed = { ts: 1200, latencyMs: null, okCount: 0, failCount: 1 };
  assert.deepEqual(withProbeGaps([point, failed], 300, 5), [point, failed]);
});

test("延迟图在缩短探测周期后仍能标出孤立的历史样本，跳过空桶和连续线段", () => {
  const hourly = Array.from({ length: 60 }, (_, i) => ({
    ts: i * 3600, latencyMs: i, okCount: 1, failCount: 0,
  }));
  const plot = withProbeGaps(hourly, 1800, 5);
  assert.deepEqual(plot.filter((_, i) => isIsolatedLatencyPoint(plot, i)), hourly);

  const failed = { ts: 1800, latencyMs: null, okCount: 0, failCount: 1 };
  const mixed = [hourly[0], failed, hourly[1], { ...hourly[1], ts: 5400 }];
  assert.deepEqual(mixed.filter((_, i) => isIsolatedLatencyPoint(mixed, i)), [hourly[0]]);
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

test("uptimeFromCounts: 区分无样本、全成功、全失败与极少数成功或失败", () => {
  assert.equal(uptimeFromCounts(0, 0), null);
  assert.equal(uptimeFromCounts(0, 100), 0);
  assert.equal(uptimeFromCounts(100, 100), 100);
  assert.equal(uptimeFromCounts(1, 3), 33.3);
  assert.equal(uptimeFromCounts(1, 43_200), (1 / 43_200) * 100);
  assert.equal(uptimeFromCounts(43_199, 43_200), (43_199 / 43_200) * 100);
  const probes = Array.from({ length: 3000 }, (_, ts) => ({ ts, ok: ts !== 0, latencyMs: null }));
  assert.equal(uptimePct(probes), (2999 / 3000) * 100);
});

test("parseRange: 非法值回退 24h", () => {
  assert.equal(parseRange("7d"), "7d");
  assert.equal(parseRange("30d"), "30d");
  assert.equal(parseRange("junk"), "24h");
  assert.equal(parseRange(null), "24h");
});
