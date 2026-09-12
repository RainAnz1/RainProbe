import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDuration, formatRelative } from "@/lib/format";

test("formatDuration: 秒/分/时/天", () => {
  assert.equal(formatDuration(30), "30 秒");
  assert.equal(formatDuration(120), "2 分钟");
  assert.equal(formatDuration(3700), "1 小时 1 分钟");
  assert.equal(formatDuration(3600), "1 小时");
  assert.equal(formatDuration(90_000), "1 天 1 小时");
});

test("formatRelative: 相对时间", () => {
  assert.equal(formatRelative(1000, 1030), "刚刚");
  assert.equal(formatRelative(1000, 1360), "6 分钟前");
  assert.equal(formatRelative(1000, 5000), "1 小时前");
  assert.equal(formatRelative(1000, 100_000), "1 天前");
  assert.equal(formatRelative(null, 1000), "—");
});
