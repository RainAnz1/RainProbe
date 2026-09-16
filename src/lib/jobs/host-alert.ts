import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { sendAlert } from "@/lib/alerts";
import { escalationLevelFor, globalEscalationSteps } from "@/lib/alert-rules";
import { getProbeNodes, getLatestHostMetrics } from "@/lib/queries";
import {
  getHostAlertThresholds,
  hostAlertsDisabled,
  METRIC_LABELS,
  formatMetricValue,
  formatThreshold,
  type HostAlertMetricKind,
} from "@/lib/host/alert-config";
import type { NotificationEvent } from "@/lib/notify-bot";

const DEDUP_OPEN_WINDOW = 30 * 24 * 3600;
const DEDUP_RESOLVED_WINDOW = 3600;

interface MetricEval {
  kind: HostAlertMetricKind;
  value: number;
  threshold: number;
}

interface NodeEvalResult {
  hasFreshData: boolean;
  breached: MetricEval[];
}

async function evaluateNode(nodeId: string): Promise<NodeEvalResult> {
  const m = await getLatestHostMetrics(nodeId);
  if (!m || !m.isFresh) return { hasFreshData: false, breached: [] };
  const t = getHostAlertThresholds();
  const breached: MetricEval[] = [];
  if (m.diskMaxUsedPct != null && m.diskMaxUsedPct >= t.diskPct) {
    breached.push({ kind: "disk", value: m.diskMaxUsedPct, threshold: t.diskPct });
  }
  if (m.memUsedPct != null && m.memUsedPct >= t.memPct) {
    breached.push({ kind: "mem", value: m.memUsedPct, threshold: t.memPct });
  }
  if (m.cpuCount != null) {
    const loadThr = t.loadRatio * m.cpuCount;
    if (m.load5 != null && m.load5 >= loadThr) {
      breached.push({ kind: "load", value: m.load5, threshold: loadThr });
    }
  }
  return { hasFreshData: true, breached };
}

async function getOpenAlert(nodeId: string, kind: HostAlertMetricKind) {
  const [row] = await db.select().from(schema.hostAlerts)
    .where(and(
      eq(schema.hostAlerts.nodeId, nodeId),
      eq(schema.hostAlerts.metricKind, kind),
      isNull(schema.hostAlerts.resolvedAt),
    )).limit(1);
  return row;
}

async function getOpenAlerts(nodeId: string) {
  return db.select().from(schema.hostAlerts)
    .where(and(eq(schema.hostAlerts.nodeId, nodeId), isNull(schema.hostAlerts.resolvedAt)));
}

async function nodeInfo(nodeId: string): Promise<{ name: string; region: string }> {
  const n = (await getProbeNodes()).find((p) => p.id === nodeId);
  return n ? { name: n.name, region: n.region } : { name: nodeId, region: "" };
}

function buildSummary(
  name: string, kind: HostAlertMetricKind, value: number, threshold: number,
): string {
  return `${name} ${METRIC_LABELS[kind]}${formatMetricValue(kind, value)}，超过阈值${formatThreshold(kind, threshold)}`;
}

type OpenAlert = NonNullable<Awaited<ReturnType<typeof getOpenAlert>>>;

async function sendOpenNotification(
  alertId: number, nodeId: string, eval_: MetricEval, count: number,
): Promise<void> {
  const info = await nodeInfo(nodeId);
  const event: NotificationEvent = {
    kind: "host", action: "open",
    node: { id: nodeId, name: info.name, region: info.region },
    hostAlertId: alertId,
  };
  await sendAlert({
    title: `⚠️ 主机告警：${METRIC_LABELS[eval_.kind]}超限`,
    body: `${buildSummary(info.name, eval_.kind, eval_.value, eval_.threshold)}\n已持续 ${count} 分钟`,
    dedupKey: `host:${eval_.kind}:open:${alertId}`,
    dedupWindowSec: DEDUP_OPEN_WINDOW,
    event,
  });
}

async function sendResolvedNotification(alert: OpenAlert, nodeId: string): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const kind = alert.metricKind as HostAlertMetricKind;
  const info = await nodeInfo(nodeId);
  const dur = Math.round((now - alert.startedAt) / 60);
  await db.update(schema.hostAlerts).set({ resolvedAt: now })
    .where(eq(schema.hostAlerts.id, alert.id));
  const event: NotificationEvent = {
    kind: "host", action: "resolved",
    node: { id: nodeId, name: info.name, region: info.region },
    hostAlertId: alert.id,
  };
  await sendAlert({
    title: `✅ 主机恢复：${METRIC_LABELS[kind]}恢复正常`,
    body: `${info.name} ${METRIC_LABELS[kind]}已恢复正常，告警持续了 ${dur} 分钟`,
    dedupKey: `host:${kind}:resolved:${alert.id}`,
    dedupWindowSec: DEDUP_RESOLVED_WINDOW,
    event,
  });
}

async function sendEscalation(
  alert: OpenAlert, nodeId: string, level: number, totalLevels: number,
): Promise<void> {
  const kind = alert.metricKind as HostAlertMetricKind;
  const info = await nodeInfo(nodeId);
  const ageMin = Math.round((Math.floor(Date.now() / 1000) - alert.startedAt) / 60);
  const event: NotificationEvent = {
    kind: "host", action: "escalate", level,
    node: { id: nodeId, name: info.name, region: info.region },
    hostAlertId: alert.id,
  };
  await sendAlert({
    title: `⏫ [L${level}/${totalLevels}] 主机告警升级：${METRIC_LABELS[kind]}`,
    body: `${info.name} ${METRIC_LABELS[kind]}持续超限 ${ageMin} 分钟`,
    dedupKey: `host:${kind}:escalate:${alert.id}:L${level}`,
    dedupWindowSec: DEDUP_OPEN_WINDOW,
    event,
  });
}

async function processNode(nodeId: string): Promise<void> {
  const thresholds = getHostAlertThresholds();
  const { hasFreshData, breached } = await evaluateNode(nodeId);
  const breachedKinds = new Set(breached.map((b) => b.kind));

  if (hasFreshData) {
    for (const open of await getOpenAlerts(nodeId)) {
      const kind = open.metricKind as HostAlertMetricKind;
      if (!breachedKinds.has(kind)) {
        if (open.consecutiveCount >= thresholds.sustainedMinutes) {
          await sendResolvedNotification(open, nodeId);
        } else {
          const now = Math.floor(Date.now() / 1000);
          await db.update(schema.hostAlerts).set({ resolvedAt: now })
            .where(eq(schema.hostAlerts.id, open.id));
        }
      }
    }
  }

  for (const eval_ of breached) {
    const existing = await getOpenAlert(nodeId, eval_.kind);
    if (existing) {
      const newCount = existing.consecutiveCount + 1;
      const info = await nodeInfo(nodeId);
      await db.update(schema.hostAlerts)
        .set({
          currentValue: eval_.value,
          threshold: eval_.threshold,
          consecutiveCount: newCount,
          summary: buildSummary(info.name, eval_.kind, eval_.value, eval_.threshold),
        })
        .where(eq(schema.hostAlerts.id, existing.id));
      if (newCount === thresholds.sustainedMinutes) {
        await sendOpenNotification(existing.id, nodeId, eval_, newCount);
      } else if (newCount > thresholds.sustainedMinutes) {
        const steps = globalEscalationSteps();
        if (steps.length > 0) {
          const ageSec = Math.floor(Date.now() / 1000) - existing.startedAt;
          const level = escalationLevelFor(ageSec, steps);
          if (level > 0) {
            await sendEscalation(existing, nodeId, level, steps.length);
          }
        }
      }
    } else {
      const now = Math.floor(Date.now() / 1000);
      const info = await nodeInfo(nodeId);
      const [inserted] = await db.insert(schema.hostAlerts)
        .values({
          nodeId, metricKind: eval_.kind, threshold: eval_.threshold,
          currentValue: eval_.value, consecutiveCount: 1, startedAt: now,
          summary: buildSummary(info.name, eval_.kind, eval_.value, eval_.threshold),
        })
        .returning({ id: schema.hostAlerts.id });
      if (thresholds.sustainedMinutes <= 1) {
        await sendOpenNotification(inserted.id, nodeId, eval_, 1);
      }
    }
  }
}

export async function runHostAlertCheck(): Promise<void> {
  if (hostAlertsDisabled()) return;
  const nodes = (await getProbeNodes()).filter((n) => n.enabled);
  for (const node of nodes) {
    await processNode(node.id);
  }
}
