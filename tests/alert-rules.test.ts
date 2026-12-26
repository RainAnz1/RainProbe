import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isMinuteInQuietHours,
  minuteOfDay,
  quietHoursTimeZone,
  targetAlertDecision,
  type TargetAlertSettings,
} from "@/lib/alert-rules";

const enabled: TargetAlertSettings = {
  alertsEnabled: true,
  alertDownEnabled: true,
  alertSslEnabled: true,
  alertGfwEnabled: true,
  quietStartMin: null,
  quietEndMin: null,
  maintenanceUntil: null,
};

test("静默时段支持普通区间和跨午夜区间", () => {
  assert.equal(isMinuteInQuietHours(9 * 60, 8 * 60, 10 * 60), true);
  assert.equal(isMinuteInQuietHours(10 * 60, 8 * 60, 10 * 60), false);
  assert.equal(isMinuteInQuietHours(23 * 60, 22 * 60, 7 * 60), true);
  assert.equal(isMinuteInQuietHours(6 * 60, 22 * 60, 7 * 60), true);
  assert.equal(isMinuteInQuietHours(12 * 60, 22 * 60, 7 * 60), false);
});

test("静默时间与显示时区一致，非法时区回退到上海", (t) => {
  const previous = process.env.TZ;
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
  const ts = Date.UTC(2026, 8, 15, 15, 30) / 1000;
  process.env.TZ = "UTC";
  assert.equal(quietHoursTimeZone(), "UTC");
  assert.equal(minuteOfDay(ts), 15 * 60 + 30);
  process.env.TZ = "invalid-zone";
  assert.equal(quietHoursTimeZone(), "Asia/Shanghai");
  assert.equal(minuteOfDay(ts), 23 * 60 + 30);
  assert.deepEqual(
    targetAlertDecision({ ...enabled, quietStartMin: 22 * 60, quietEndMin: 7 * 60 }, "down", ts),
    { allowed: false, reason: "quiet_hours" },
  );
});

test("维护窗口、总开关和事件类型开关可分别抑制告警", () => {
  assert.deepEqual(
    targetAlertDecision({ ...enabled, maintenanceUntil: 200 }, "down", 100),
    { allowed: false, reason: "maintenance" },
  );
  assert.deepEqual(
    targetAlertDecision({ ...enabled, alertsEnabled: false }, "down", 100),
    { allowed: false, reason: "alerts_disabled" },
  );
  assert.deepEqual(
    targetAlertDecision({ ...enabled, alertSslEnabled: false }, "ssl", 100),
    { allowed: false, reason: "kind_disabled" },
  );
  assert.deepEqual(targetAlertDecision(enabled, "gfw", 100), { allowed: true, reason: null });
});
