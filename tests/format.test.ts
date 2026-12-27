import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDuration, formatRelative, formatUptime, maintenanceInput, maintenanceTimestamp, minuteToTime } from "@/lib/format";

test("静默时间在编辑页和详情页使用相同的 24 小时格式", () => {
  assert.equal(minuteToTime(undefined), "");
  assert.equal(minuteToTime(null), "");
  assert.equal(minuteToTime(0), "00:00");
  assert.equal(minuteToTime(65), "01:05");
  assert.equal(minuteToTime(1439), "23:59");
});

test("维护窗口按北京时间跨日，未改截止时间时保留秒数", () => {
  const original = Date.UTC(2026, 11, 31, 16, 5, 37) / 1000;
  assert.equal(maintenanceInput(original), "2027-01-01T00:05");
  assert.equal(maintenanceTimestamp("2027-01-01T00:05", original), original);
  assert.equal(maintenanceTimestamp("2027-01-01T00:06", original), original + 23);
  assert.equal(maintenanceTimestamp("2027-01-01T00:05"), original - 37);
  assert.equal(maintenanceTimestamp("", original), null);
  assert.equal(maintenanceInput(null), "");
});

test("formatUptime: 只在确实全成功或全失败时显示 100% 或 0%", () => {
  assert.equal(formatUptime(null), "—");
  assert.equal(formatUptime(0), "0.0%");
  assert.equal(formatUptime(100), "100.0%");
  assert.equal(formatUptime(86.43), "86.4%");
  assert.equal(formatUptime(99.95), "99.95%");
  assert.equal(formatUptime(99.99), "99.99%");
  assert.equal(formatUptime(99.998), ">99.99%");
  assert.equal(formatUptime(0.033), "0.03%");
  assert.equal(formatUptime(0.01), "0.01%");
  assert.equal(formatUptime(0.002), "<0.01%");
});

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
