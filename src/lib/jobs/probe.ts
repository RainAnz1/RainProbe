import { and, eq, gte, lte, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Target } from "@/lib/db";
import { mapWithConcurrency } from "@/lib/concurrency";
import { errorText } from "@/lib/errors";
import { runProbeForTarget } from "@/lib/probes/dispatch";
import { getRecentLocalProbes, getTargetById, hasRecoveredFromProbes, isCleanProbe, LOCAL_PROBE_NODE_ID } from "@/lib/queries";
import {
  classifyProbeError, httpStatusFamily, httpStatusFromError, httpStatusLabel, probeFailure, PROBE_ERROR_LABELS, type ProbeErrorKind,
} from "@/lib/probes/probe-error";
import type { PingOutcome } from "@/lib/probes/tcp";
import { sendTargetAlert } from "@/lib/alerts";
import { formatDuration } from "@/lib/format";
import { formatProbeAddress } from "@/lib/target-address";
import { currentCheckTarget, findOpenIncident, openIncident, resolveIncident } from "@/lib/jobs/incidents";
import { escalateSustainedIncident } from "@/lib/jobs/escalation";

const PROBE_CONCURRENCY = 8;

const PROBE_GUIDANCE: Record<ProbeErrorKind, string> = {
  timeout: "检查服务是否在线、目标端口是否放行，并从监控主机侧复测连通性。",
  dns: "检查域名解析记录、DNS 服务和监控主机的 DNS 配置。",
  connection_refused: "检查服务进程是否启动，并确认目标端口处于监听状态。",
  tls: "检查 HTTPS 端口的证书有效期、域名匹配和证书链。",
  http_status: "查看应用和反向代理日志，核对健康检查路径与预期状态码。",
  network: "检查监控主机到目标的路由、防火墙和网络连接。",
  unknown: "检查服务日志和监听端口，并从监控主机侧复测。",
};

function probeFailureName(kind: ProbeErrorKind): string {
  return kind === "unknown" ? "服务不可用" : PROBE_ERROR_LABELS[kind];
}

function httpStatusAdvice(status: number): string {
  if (status === 401 || status === 403) return "核对探测路径的认证要求和访问权限。";
  if (status === 404) return "核对健康检查路径和反向代理的路由配置。";
  if (status === 429) return "检查接口限流规则和探测频率。";
  const family = httpStatusFamily(status);
  if (family === "4xx") return "核对请求方法、路径、Host 请求头和访问权限。";
  if (family === "5xx") return "检查上游服务状态、反向代理和应用错误日志。";
  return PROBE_GUIDANCE.http_status;
}

/** 仅在真正发出升级通知时调用，避免每轮都多一次统计查询。 */
async function countFailedProbesSince(target: Target, startedAt: number): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`count(*)` })
    .from(schema.probeResults)
    .where(
      and(
        eq(schema.probeResults.targetId, target.id),
        eq(schema.probeResults.revision, target.probeRevision),
        eq(schema.probeResults.nodeId, LOCAL_PROBE_NODE_ID),
        gte(schema.probeResults.ts, startedAt),
        lte(schema.probeResults.ts, Math.floor(Date.now() / 1000)),
        eq(schema.probeResults.ok, false),
      ),
    )
    .limit(1);
  return Number(row?.total ?? 0);
}

/** 每轮探测：对所有启用目标并发探测一次并落库 */
export async function runProbeCycle(): Promise<void> {
  const list: Target[] = await db
    .select()
    .from(schema.targets)
    .where(eq(schema.targets.enabled, true));
  if (list.length === 0) return;

  await mapWithConcurrency(list, PROBE_CONCURRENCY, probeTarget);
}

/** 定时与手动探测共用落库和事件处理，每个目标完成时立即处理其告警。 */
export async function probeTarget(target: Target) {
  const ts = Math.floor(Date.now() / 1000);
  let outcome: PingOutcome;
  try {
    outcome = await runProbeForTarget(target);
  } catch (err) {
    const error = errorText(err);
    outcome = { ok: false, latencyMs: null, error };
  }
  const result = {
    ok: outcome.ok,
    latencyMs: outcome.latencyMs,
    error: outcome.error ?? null,
    errorKind: outcome.ok ? null : (outcome.errorKind ?? classifyProbeError(outcome.error)),
    retryCount: outcome.retryCount ?? 0,
  };
  // 已停用的目标仍允许手动诊断，不将手动结果混入监控记录。
  if (!target.enabled) {
    const latest = await getTargetById(target.id);
    return latest?.settingsRevision === target.settingsRevision ? result : null;
  }
  const current = await currentCheckTarget(target, "down");
  if (!current) return null;
  const [inserted] = await db.insert(schema.probeResults).values({
    ...result,
    targetId: target.id,
    revision: target.probeRevision,
    ts,
    method: target.checkMethod,
  }).returning({ id: schema.probeResults.id });
  await reconcileDownIncident(current, inserted.id);
  return result;
}

export async function reconcileDownIncident(target: Target, insertedId?: number): Promise<void> {
  if (!target.enabled) return;
  const now = Math.floor(Date.now() / 1000);
  const recent = await getRecentLocalProbes(target, target.recoveryThreshold, now);
  const latest = recent[0];
  if (!latest) return;
  // 晚到的旧样本不能代替新探测重复发故障通知，但可能刚好补齐连续成功次数。
  if (insertedId !== undefined && latest.id !== insertedId && !isCleanProbe(latest)) return;

  const open = await findOpenIncident(target, "down", latest.id);
  const icmp = target.checkMethod === "icmp";

  if (!isCleanProbe(latest)) {
    const unstable = latest.ok;
    const failure = probeFailure(latest);
    const errorKind = failure.errorKind ?? "unknown";
    const status = target.checkMethod === "http" ? failure.httpStatus : null;
    const problem = status !== null ? httpStatusLabel(status)
      : icmp ? (unstable ? "ICMP 响应不稳定" : "ICMP 探测失败")
      : unstable ? "连接不稳定" : errorKind === "timeout" ? "连接超时" : "不可用";
    const detail = unstable
      ? `经过 ${latest.retryCount} 次重试后才连接成功`
      : (latest.error ?? "探测失败");
    // 样本在发起探测时计时。若从超时返回后才开始统计，升级明细会漏掉首次失败。
    const startedAt = open?.startedAt ?? latest.ts;
    const incident = open ?? await openIncident(target, "down", detail, startedAt, latest.id);
    if (!incident) return;
    const incidentId = incident.id;
    const method = target.checkMethod.toUpperCase();
    // 飞书标题已展示状态码，卡片正文补充期望范围和重试次数。其他渠道保留原错误正文。
    const httpDetail = status === null ? null
      : `本轮 ${target.httpMethod} 请求返回的状态码不在预期范围 ${target.expectedStatusMin}-${target.expectedStatusMax} 内。`
        + (latest.retryCount ? `已重试 ${latest.retryCount} 次。` : "");
    const diagnosis = httpDetail ?? (unstable
      ? `本轮 ${method} 探测经过 ${latest.retryCount} 次重试后才成功。`
      : `本轮 ${method} 探测失败（${PROBE_ERROR_LABELS[errorKind]}）：${detail}。`);
    await sendTargetAlert(target, "down", {
      title: `${unstable ? "🟠" : "🔴"} ${target.name} ${problem}`,
      body: `${formatProbeAddress(target)} 本轮探测：${detail}`,
      dedupKey: unstable ? `down:unstable:${incidentId}` : `down:open:${incidentId}`,
      dedupWindowSec: 30 * 86_400,
      event: { kind: "down", action: "open", incidentId, severity: unstable ? "warning" : "critical" },
      feishu: {
        eventName: unstable || icmp || status !== null ? problem : probeFailureName(errorKind),
        durationSec: now - startedAt,
        detail: diagnosis,
        advice: status !== null ? httpStatusAdvice(status)
          : icmp ? "检查监控主机的 ping 权限和目标的 ICMP 放行规则。业务端口需单独复测。"
          : unstable ? "检查网络丢包、服务负载和代理日志。" : PROBE_GUIDANCE[errorKind],
      },
    }, now);
    if (!open) return;
    const recentProblem = status !== null ? `最近异常（${httpStatusFamily(status)}）` : "最近异常";
    await escalateSustainedIncident(target, "down", open, Math.floor(Date.now() / 1000), async () =>
      `事件期间探测失败 ${await countFailedProbesSince(target, startedAt)} 次，${recentProblem}：${detail}`,
    );
  } else if (open && hasRecoveredFromProbes(recent, target.recoveryThreshold)) {
    if (!(await resolveIncident(open.id, now, { target, probeId: latest.id }))) return;
    const durationSec = Math.max(0, now - open.startedAt);
    // 已有事件的摘要保存着首轮探测错误，或重试后连通的固定文案。
    const problem = /^经过 \d+ 次重试后才连接成功$/.test(open.summary)
      ? "连接不稳定"
      : probeFailureName(classifyProbeError(open.summary));
    const firstStatus = target.checkMethod === "http" ? httpStatusFromError(open.summary) : null;
    const eventName = firstStatus !== null ? `探测已恢复（首次异常 ${httpStatusLabel(firstStatus)}）`
      : icmp ? "ICMP 探测已恢复" : `${problem}告警已恢复`;
    await sendTargetAlert(target, "down", {
      title: `🟢 ${target.name} ${eventName}`,
      body: `${formatProbeAddress(target)} 已连续 ${target.recoveryThreshold} 次探测成功，本次异常持续 ${formatDuration(durationSec)}。`,
      dedupKey: `down:resolved:${open.id}`,
      dedupWindowSec: 3600,
      event: { kind: "down", action: "resolved", incidentId: open.id },
      feishu: {
        eventName,
        durationSec,
        detail: `已连续 ${target.recoveryThreshold} 次探测直接成功，${icmp ? "ICMP 已恢复响应" : "服务恢复可用"}。${latest.latencyMs == null ? "" : `本轮延迟 ${latest.latencyMs} ms。`}`,
      },
    }, now);
  }
}
