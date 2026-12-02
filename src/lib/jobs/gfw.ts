import { and, desc, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Target } from "@/lib/db";
import { mapWithConcurrency } from "@/lib/concurrency";
import { formatDuration } from "@/lib/format";
import { resolveIncident } from "@/lib/jobs/incidents";
import { sendTargetAlert } from "@/lib/alerts";
import { escalateSustainedIncident } from "@/lib/jobs/escalation";
import { classifyGfw, type GfwItem } from "@/lib/probes/classify";
import { LOCAL_PROBE_NODE_ID } from "@/lib/queries";
import { buildHttpProbeUrl } from "@/lib/probes/dispatch";
import { httpCheck } from "@/lib/probes/http";
import { icmpPing } from "@/lib/probes/icmp";
import { tcpPing } from "@/lib/probes/tcp";

const GFW_CONCURRENCY = 4;
/** 连续 N 次「疑似被墙」才升级为事件，减少误报 */
const GFW_CONFIRM_COUNT = 3;

export async function runGfwCycle(): Promise<void> {
  const list: Target[] = await db
    .select()
    .from(schema.targets)
    .where(eq(schema.targets.enabled, true));
  if (list.length === 0) return;

  const now = Math.floor(Date.now() / 1000);
  await mapWithConcurrency(list, GFW_CONCURRENCY, async (target) => {
    const items: GfwItem[] = [];
    const push = (
      name: string,
      p: Promise<{ ok: boolean; latencyMs: number | null; error?: string }>,
    ) =>
      p.then((r) => {
        items.push({ name, ok: r.ok, latencyMs: r.latencyMs, error: r.error ?? null });
      });

    await Promise.allSettled([
      push("tcp:80", tcpPing(target.host, 80)),
      push("tcp:443", tcpPing(target.host, 443)),
      push("http", httpCheck(buildHttpProbeUrl(target.host, 80, "http", "/"))),
      push("https", httpCheck(buildHttpProbeUrl(target.host, 443, "https", "/"))),
      push("icmp", icmpPing(target.host)),
    ]);

    const verdict = classifyGfw(items);
    await db.insert(schema.gfwChecks)
      .values({ targetId: target.id, ts: now, verdict, evidence: JSON.stringify(items) });

    await reconcileGfwIncident(target, now);
  });
}

async function reconcileGfwIncident(target: Target, now: number): Promise<void> {
  const recent = await db
    .select({ verdict: schema.gfwChecks.verdict })
    .from(schema.gfwChecks)
    .where(and(eq(schema.gfwChecks.targetId, target.id), eq(schema.gfwChecks.nodeId, LOCAL_PROBE_NODE_ID)))
    .orderBy(desc(schema.gfwChecks.ts), desc(schema.gfwChecks.id))
    .limit(GFW_CONFIRM_COUNT);
  const isBlocked = recent.length === GFW_CONFIRM_COUNT && recent.every((r) => r.verdict === "suspected_blocked");

  const [open] = await db
    .select()
    .from(schema.incidents)
    .where(
      and(
        eq(schema.incidents.targetId, target.id),
        eq(schema.incidents.kind, "gfw"),
        isNull(schema.incidents.resolvedAt),
      ),
    )
    .limit(1);

  if (isBlocked) {
    let incidentId = open?.id;
    if (!incidentId) {
      const summary = "连续多次探测（TCP/HTTP/ICMP）全部超时，疑似被墙";
      const [inserted] = await db
        .insert(schema.incidents)
        .values({ targetId: target.id, kind: "gfw", summary, startedAt: now })
        .returning({ id: schema.incidents.id });
      incidentId = inserted.id;
    }
    const startedAt = open?.startedAt ?? now;
    await sendTargetAlert(target, "gfw", {
      title: `🚫 ${target.name} 疑似被墙`,
      body: `${target.host} 连续 ${GFW_CONFIRM_COUNT} 次探测全部超时。单点判定仅供参考，请用国内网络手动验证。`,
      dedupKey: `gfw:open:${incidentId}`,
      dedupWindowSec: 30 * 86_400,
      event: { kind: "gfw", action: "open", incidentId, severity: "warning" },
      feishu: {
        eventName: "疑似被墙",
        durationSec: now - startedAt,
        detail: `从监控主机发起的 TCP、HTTP 和 ICMP 探测已连续 ${GFW_CONFIRM_COUNT} 轮超时。单点判定仅供参考。`,
        advice: "从受影响的网络复测，并检查服务状态和防火墙规则。",
      },
    }, now);
    await escalateSustainedIncident(target, "gfw", { id: incidentId, startedAt }, now, () =>
      "多轮 TCP/HTTP/ICMP 探测持续全部超时，单点判定仅供参考",
    );
  } else if (recent[0]?.verdict === "ok" && open) {
    if (!(await resolveIncident(open.id, now))) return;
    const eventName = "可达性异常告警已恢复";
    const durationSec = Math.max(0, now - open.startedAt);
    await sendTargetAlert(target, "gfw", {
      title: `✅ ${target.name} ${eventName}`,
      body: `${target.host} 被墙辅助检查恢复正常，本次异常持续 ${formatDuration(durationSec)}。`,
      dedupKey: `gfw:resolved:${open.id}`,
      dedupWindowSec: 3600,
      event: { kind: "gfw", action: "resolved", incidentId: open.id },
      feishu: {
        eventName,
        durationSec,
        detail: "本轮辅助探测已收到正常响应。若用户仍反馈访问异常，请从受影响的网络复测。",
      },
    }, now);
  }
}
