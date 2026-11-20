import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bucketProbeSeries,
  parseRange,
  uptimePct,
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
