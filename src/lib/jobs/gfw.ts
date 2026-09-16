import { and, desc, eq, gte, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Target } from "@/lib/db";
import { mapWithConcurrency } from "@/lib/concurrency";
import { sendTargetAlert } from "@/lib/alerts";
import { escalateSustainedIncident } from "@/lib/jobs/escalation";
import { classifyGfw, classifyGfwCrossRegion, type GfwItem } from "@/lib/probes/classify";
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
      .values({ targetId: target.id, ts: now, verdict, evidence: JSON.stringify(items), nodeId: "__local__" });

    await reconcileGfwIncident(target, now);
  });
}

/**
 * 被墙事件开/合（多节点版）。
 * 有跨区域节点时用 classifyGfwCrossRegion 判定；
 * confirmed_blocked 直接开事件，suspected_blocked 仍需连续确认。
 */
const NODE_ACTIVE_SECONDS = 600;

async function reconcileGfwIncident(target: Target, now: number): Promise<void> {
  // 查询活跃节点及其 region
  const activeNodes = await db
    .select({ id: schema.probeNodes.id, region: schema.probeNodes.region })
    .from(schema.probeNodes)
    .where(
      and(
        eq(schema.probeNodes.enabled, true),
        gte(schema.probeNodes.lastSeenAt, now - NODE_ACTIVE_SECONDS),
      ),
    );

  // 每个活跃节点取最新一条 GFW 检测结果
  const nodeResults: Array<{ nodeId: string; region: string; verdict: string }> = [];
  for (const node of activeNodes) {
    const [latest] = await db
      .select({ verdict: schema.gfwChecks.verdict })
      .from(schema.gfwChecks)
      .where(
        and(
          eq(schema.gfwChecks.targetId, target.id),
          eq(schema.gfwChecks.nodeId, node.id),
        ),
      )
      .orderBy(desc(schema.gfwChecks.ts))
      .limit(1);
    if (latest) {
      nodeResults.push({ nodeId: node.id, region: node.region, verdict: latest.verdict });
    }
  }

  let isBlocked = false;
  let isConfirmedCrossRegion = false;
  let hasRecovered = false;

  if (nodeResults.length === 0) {
    // 无多节点数据 → 回退到不区分节点的旧逻辑
    const recent = await db
      .select({ verdict: schema.gfwChecks.verdict })
      .from(schema.gfwChecks)
      .where(eq(schema.gfwChecks.targetId, target.id))
      .orderBy(desc(schema.gfwChecks.ts))
      .limit(GFW_CONFIRM_COUNT);
    isBlocked =
      recent.length >= GFW_CONFIRM_COUNT && recent.every((r: { verdict: string }) => r.verdict === "suspected_blocked");
    hasRecovered = recent[0]?.verdict === "ok";
  } else {
    const crossVerdict = classifyGfwCrossRegion(nodeResults);
    hasRecovered = crossVerdict === "ok";

    if (crossVerdict === "confirmed_blocked") {
      isBlocked = true;
      isConfirmedCrossRegion = true;
    } else if (crossVerdict === "suspected_blocked") {
      // 单区域 suspected 仍需连续确认
      const recent = await db
        .select({ verdict: schema.gfwChecks.verdict })
        .from(schema.gfwChecks)
        .where(eq(schema.gfwChecks.targetId, target.id))
        .orderBy(desc(schema.gfwChecks.ts))
        .limit(GFW_CONFIRM_COUNT);
      isBlocked =
        recent.length >= GFW_CONFIRM_COUNT &&
        recent.every((r: { verdict: string }) => r.verdict === "suspected_blocked" || r.verdict === "confirmed_blocked");
    }
  }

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
      const summary = isConfirmedCrossRegion
        ? "跨区域探测确认：国内节点全部超时，海外节点可达，确认被 GFW 封锁"
        : "连续多次探测（TCP/HTTP/ICMP）全部超时，疑似被墙";
      const [inserted] = await db
        .insert(schema.incidents)
        .values({ targetId: target.id, kind: "gfw", summary, startedAt: now })
        .returning({ id: schema.incidents.id });
      incidentId = inserted.id;
    }
    const title = isConfirmedCrossRegion
      ? `🚫 ${target.name} 确认被墙`
      : `🚫 ${target.name} 疑似被墙`;
    const body = isConfirmedCrossRegion
      ? `${target.host} 国内节点全部无法访问，海外节点正常可达，确认被 GFW 封锁。`
      : `${target.host} 连续 ${GFW_CONFIRM_COUNT} 次探测全部超时。单点判定仅供参考，请用国内网络手动验证。`;
    await sendTargetAlert(target, "gfw", {
      title,
      body,
      dedupKey: `gfw:open:${incidentId}`,
      dedupWindowSec: 30 * 86_400,
      event: { kind: "gfw", action: "open", incidentId },
    }, now);
    const startedAt = open?.startedAt ?? now;
    await escalateSustainedIncident(target, "gfw", { id: incidentId, startedAt }, now, () =>
      isConfirmedCrossRegion
        ? "跨区域探测持续确认被 GFW 封锁"
        : "多轮 TCP/HTTP/ICMP 探测持续全部超时，单点判定仅供参考",
    );
  } else if (hasRecovered && open) {
    await db.update(schema.incidents)
      .set({ resolvedAt: now })
      .where(eq(schema.incidents.id, open.id));
    await sendTargetAlert(target, "gfw", {
      title: `✅ ${target.name} 可达性恢复`,
      body: `${target.host} 被墙检测恢复正常。`,
      dedupKey: `gfw:resolved:${open.id}`,
      dedupWindowSec: 3600,
      event: { kind: "gfw", action: "resolved", incidentId: open.id },
    }, now);
  }
}
