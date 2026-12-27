import type { Target } from "@/lib/db";

export type TargetAlertKind = "down" | "ssl" | "gfw";
export type AlertSuppressionReason = "alerts_disabled" | "kind_disabled" | "maintenance" | "quiet_hours" | "target_changed";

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

export type TargetEscalationSettings = Pick<Target, "alertEscalationEnabled" | "alertEscalationSteps">;

/** 升级阶梯最多 5 级，单级最长 7 天，避免无意义的超长配置。 */
export const MAX_ESCALATION_STEPS = 5;
export const MAX_ESCALATION_STEP_MIN = 10_080;
/** 未配置 ALERT_ESCALATION_STEPS 时的内置默认阶梯（分钟）。 */
export const DEFAULT_ESCALATION_STEPS_MIN = [30, 120, 360];

/**
 * 解析升级阶梯文本。空串表示“未设置”，返回空数组；
 * 必须是严格递增的正整数分钟数。
 */
export function parseEscalationSteps(
  raw: string | null | undefined,
): { ok: true; value: number[] } | { ok: false; error: string } {
  const text = (raw ?? "").trim();
  if (text === "") return { ok: true, value: [] };
  const parts = text.split(/[,，\s]+/).filter((part) => part !== "");
  if (parts.length > MAX_ESCALATION_STEPS) {
    return { ok: false, error: `升级阶梯最多 ${MAX_ESCALATION_STEPS} 级` };
  }
  const value: number[] = [];
  for (const part of parts) {
    const minutes = Number(part);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_ESCALATION_STEP_MIN) {
      return { ok: false, error: `升级阶梯必须是 1-${MAX_ESCALATION_STEP_MIN} 的整数分钟数` };
    }
    if (value.length > 0 && minutes <= value[value.length - 1]) {
      return { ok: false, error: "升级阶梯必须严格递增" };
    }
    value.push(minutes);
  }
  return { ok: true, value };
}

export function formatEscalationSteps(steps: number[]): string {
  return steps.join(",");
}

/** 环境变量非法时回退到内置默认。空串关闭默认升级，保留目标自定义阶梯。 */
export function globalEscalationSteps(): number[] {
  const raw = process.env.ALERT_ESCALATION_STEPS;
  if (raw === undefined) return [...DEFAULT_ESCALATION_STEPS_MIN];
  const parsed = parseEscalationSteps(raw);
  return parsed.ok ? parsed.value : [...DEFAULT_ESCALATION_STEPS_MIN];
}

/** 目标未填写阶梯时回退到全局默认；关闭升级开关时返回空数组。 */
export function resolveEscalationSteps(
  target: TargetEscalationSettings,
  globalSteps: number[] = globalEscalationSteps(),
): number[] {
  if (!target.alertEscalationEnabled) return [];
  const parsed = parseEscalationSteps(target.alertEscalationSteps);
  if (!parsed.ok) return globalSteps;
  return parsed.value.length > 0 ? parsed.value : globalSteps;
}

/**
 * 返回故障已跨过的最高升级等级（1 起），未达到首级返回 0。
 * 只返回最高等级：维护窗口或静默时段结束后不会一次性补发一串低等级通知。
 */
export function escalationLevelFor(ageSec: number, stepsMin: number[]): number {
  let level = 0;
  for (let index = 0; index < stepsMin.length; index += 1) {
    if (ageSec < stepsMin[index] * 60) break;
    level = index + 1;
  }
  return level;
}

/** 支持普通区间和跨午夜区间；结束分钟不包含在静默时段内。 */
export function isMinuteInQuietHours(minute: number, start: number | null, end: number | null): boolean {
  if (start === null || end === null || start === end) return false;
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

function quietHoursClock(timeZone = process.env.TZ || "Asia/Shanghai") {
  const options: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  try {
    return new Intl.DateTimeFormat("en-US", { ...options, timeZone });
  } catch {
    return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "Asia/Shanghai" });
  }
}

export function quietHoursTimeZone(): string {
  return quietHoursClock().resolvedOptions().timeZone;
}

export function minuteOfDay(ts: number, timeZone?: string): number {
  const parts = quietHoursClock(timeZone).formatToParts(new Date(ts * 1000));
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
