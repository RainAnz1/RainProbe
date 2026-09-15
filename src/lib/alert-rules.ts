import type { Target } from "@/lib/db";

export type TargetAlertKind = "down" | "ssl" | "gfw";
export type AlertSuppressionReason = "alerts_disabled" | "kind_disabled" | "maintenance" | "quiet_hours";

export interface AlertRuleDecision {
  allowed: boolean;
  reason: AlertSuppressionReason | null;
}

export type TargetAlertSettings = Pick<
  Target,
  | "alertsEnabled"
  | "alertDownEnabled"
  | "alertSslEnabled"
  | "alertGfwEnabled"
  | "quietStartMin"
  | "quietEndMin"
  | "maintenanceUntil"
>;

/** 支持普通区间和跨午夜区间；结束分钟不包含在静默时段内。 */
export function isMinuteInQuietHours(minute: number, start: number | null, end: number | null): boolean {
  if (start === null || end === null || start === end) return false;
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

export function minuteOfDay(ts: number, timeZone = process.env.TZ || "Asia/Shanghai"): number {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(ts * 1000));
  } catch {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Shanghai",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(ts * 1000));
  }
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((part) => part.type === "minute")?.value ?? 0);
  return hour * 60 + minute;
}

export function targetAlertDecision(
  target: TargetAlertSettings,
  kind: TargetAlertKind,
  now = Math.floor(Date.now() / 1000),
): AlertRuleDecision {
  if (!target.alertsEnabled) return { allowed: false, reason: "alerts_disabled" };
  if (
    (kind === "down" && !target.alertDownEnabled)
    || (kind === "ssl" && !target.alertSslEnabled)
    || (kind === "gfw" && !target.alertGfwEnabled)
  ) {
    return { allowed: false, reason: "kind_disabled" };
  }
  if (target.maintenanceUntil !== null && target.maintenanceUntil > now) {
    return { allowed: false, reason: "maintenance" };
  }
  if (isMinuteInQuietHours(minuteOfDay(now), target.quietStartMin, target.quietEndMin)) {
    return { allowed: false, reason: "quiet_hours" };
  }
  return { allowed: true, reason: null };
}
