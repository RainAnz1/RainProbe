import { sendTargetAlert } from "@/lib/alerts";
import { escalationLevelFor, resolveEscalationSteps, type TargetAlertKind } from "@/lib/alert-rules";
import type { Target } from "@/lib/db";
import { formatDateTime, formatDuration } from "@/lib/format";

export interface SustainedIncident {
  id: number;
  startedAt: number;
}

export interface EscalationOutcome {
  /** 已跨过的最高等级；0 表示未达到首级或未启用升级。 */
  level: number;
  /** 该目标生效的阶梯，便于调用方记录和测试断言。 */
  stepsMin: number[];
}

/**
 * 持续故障升级通知：按目标生效的阶梯计算故障时长跨过的最高等级，并对该等级发送一次通知。
 *
 * 设计要点：
 * - 只通知「当前最高等级」。维护窗口或静默时段结束后不会一次性补发一串低等级通知。
 * - 去重键绑定事件 id 和等级，因此复用现有的按渠道独立去重、失败退避与发送记录：
 *   同一等级成功后不再重复通知，全部渠道失败则在后续每轮自动重试。
 * - 通过 `sendTargetAlert` 发送，维护窗口、静默时段和事件类型开关照常抑制升级通知。
 */
export async function escalateSustainedIncident(
  target: Target,
  kind: TargetAlertKind,
  incident: SustainedIncident,
  now: number,
  detail?: () => string | Promise<string>,
): Promise<EscalationOutcome> {
  const stepsMin = resolveEscalationSteps(target);
  if (stepsMin.length === 0) return { level: 0, stepsMin };

  const ageSec = Math.max(0, now - incident.startedAt);
  const level = escalationLevelFor(ageSec, stepsMin);
  if (level === 0) return { level: 0, stepsMin };

  const detailText = detail ? await detail() : "";
  await sendTargetAlert(
    target,
    kind,
    {
      title: `⏫ [L${level}/${stepsMin.length}] ${target.name} 故障持续 ${formatDuration(ageSec)}`,
      body:
        `${target.host}:${target.port} 自 ${formatDateTime(incident.startedAt)} 起故障未恢复，`
        + `已持续 ${formatDuration(ageSec)}${detailText ? `，${detailText}` : ""}。`
        + `升级阶梯 ${stepsMin.join("/")} 分钟，本次触发第 ${level} 级。`,
      dedupKey: `${kind}:escalate:${incident.id}:L${level}`,
      dedupWindowSec: 30 * 86_400,
      event: { kind, action: "escalate", level, incidentId: incident.id, severity: "critical" },
      feishu: {
        eventName: `${kind === "gfw" ? "可达性异常" : "服务故障"}升级（第 ${level} 级）· 已持续 ${formatDuration(ageSec)}`,
        durationSec: ageSec,
        detail: `故障仍未恢复，已达到 ${stepsMin[level - 1]} 分钟升级阈值。${detailText ? `${detailText}。` : ""}`,
        advice: "优先检查服务日志和网络连通性。",
      },
    },
    now,
  );
  return { level, stepsMin };
}
