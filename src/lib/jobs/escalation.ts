import { sendTargetAlert } from "@/lib/alerts";
import { escalationLevelFor, resolveEscalationSteps, type TargetAlertKind } from "@/lib/alert-rules";
import type { Target } from "@/lib/db";
import { formatDateTime, formatDuration } from "@/lib/format";
import { formatProbeAddress } from "@/lib/target-address";
import { currentCheckTarget } from "@/lib/jobs/incidents";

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
  checked: Target,
  kind: TargetAlertKind,
  incident: SustainedIncident,
  now: number,
  detail?: () => string | Promise<string>,
): Promise<EscalationOutcome> {
  const ageSec = Math.max(0, now - incident.startedAt);
  const previousSteps = resolveEscalationSteps(checked);
  // 最短阶梯为一分钟。首告投递期间也可能开启升级或下调阶梯。
  if (ageSec < 60) return { level: 0, stepsMin: previousSteps };
  if (!escalationLevelFor(ageSec, previousSteps)) {
    const current = await currentCheckTarget(checked, kind, incident.id);
    const stepsMin = current ? resolveEscalationSteps(current) : [];
    if (!escalationLevelFor(ageSec, stepsMin)) return { level: 0, stepsMin };
  }

  // 明细可能还要查询历史，完成后再用同一份快照确认事件、计算等级并生成文案。
  const detailText = detail ? await detail() : "";
  const target = await currentCheckTarget(checked, kind, incident.id);
  if (!target) return { level: 0, stepsMin: [] };
  const stepsMin = resolveEscalationSteps(target);
  const level = escalationLevelFor(ageSec, stepsMin);
  if (level === 0) return { level: 0, stepsMin };

  const reachability = kind === "gfw";
  const icmp = kind === "down" && target.checkMethod === "icmp";
  const problem = reachability ? "辅助可达性异常" : icmp ? "ICMP 探测异常" : "故障";
  const address = reachability ? target.host : formatProbeAddress(target);
  const { decision } = await sendTargetAlert(
    target,
    kind,
    {
      title: `⏫ [L${level}/${stepsMin.length}] ${target.name} ${problem}持续 ${formatDuration(ageSec)}`,
      body:
        `${address} 自 ${formatDateTime(incident.startedAt)} 起${problem}未恢复，`
        + `已持续 ${formatDuration(ageSec)}${detailText ? `，${detailText}` : ""}。`
        + `升级阶梯 ${stepsMin.join("/")} 分钟，本次触发第 ${level} 级。`,
      dedupKey: `${kind}:escalate:${incident.id}:L${level}`,
      dedupWindowSec: 30 * 86_400,
      event: { kind, action: "escalate", level, incidentId: incident.id, severity: "critical" },
      feishu: {
        eventName: `${reachability ? "可达性异常" : icmp ? problem : "服务故障"}升级（第 ${level} 级）· 已持续 ${formatDuration(ageSec)}`,
        durationSec: ageSec,
        detail: `${problem}仍未恢复，已达到 ${stepsMin[level - 1]} 分钟升级阈值。${detailText ? `${detailText}。` : ""}`,
        advice: reachability || icmp ? "从受影响的网络复测实际业务端口，并检查防火墙规则。" : "优先检查服务日志和网络连通性。",
      },
    },
    now,
  );
  return { level: decision.reason === "target_changed" ? 0 : level, stepsMin };
}
