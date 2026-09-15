import { and, desc, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Target } from "@/lib/db";
import { mapWithConcurrency } from "@/lib/concurrency";
import { sendTargetAlert } from "@/lib/alerts";
import { escalateSustainedIncident } from "@/lib/jobs/escalation";
import { classifyGfw, type GfwItem } from "@/lib/probes/classify";
import { buildHttpProbeUrl } from "@/lib/probes/dispatch";
import { httpCheck } from "@/lib/probes/http";
import { icmpPing } from "@/lib/probes/icmp";
import { tcpPing } from "@/lib/probes/tcp";

const GFW_CONCURRENCY = 4;
/** 连续 N 次「疑似被墙」才升级为事件，减少误报 */
const GFW_CONFIRM_COUNT = 3;

export async function runGfwCycle(): Promise<void> {
  const list = db
    .select()
    .from(schema.targets)
    .where(eq(schema.targets.enabled, true))
    .all();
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
    db.insert(schema.gfwChecks)
      .values({ targetId: target.id, ts: now, verdict, evidence: JSON.stringify(items) })
      .run();

    await reconcileGfwIncident(target, verdict, now);
  });
}

/**
 * 被墙事件开/合。告警去重键绑定事件 id：发送失败会在后续每轮自动重试，
 * 成功后 30 天内不重复通知。
 */
async function reconcileGfwIncident(target: Target, verdict: string, now: number): Promise<void> {
  const recent = db
    .select({ verdict: schema.gfwChecks.verdict })
    .from(schema.gfwChecks)
    .where(eq(schema.gfwChecks.targetId, target.id))
    .orderBy(desc(schema.gfwChecks.ts))
    .limit(GFW_CONFIRM_COUNT)
    .all();
  const suspected =
    recent.length >= GFW_CONFIRM_COUNT && recent.every((r) => r.verdict === "suspected_blocked");

  const open = db
    .select()
    .from(schema.incidents)
    .where(
      and(
        eq(schema.incidents.targetId, target.id),
        eq(schema.incidents.kind, "gfw"),
        isNull(schema.incidents.resolvedAt),
      ),
    )
    .get();

  if (suspected) {
    let incidentId = open?.id;
    if (!incidentId) {
      const result = db
        .insert(schema.incidents)
        .values({
          targetId: target.id,
          kind: "gfw",
          summary: "连续多次探测（TCP/HTTP/ICMP）全部超时，疑似被墙",
          startedAt: now,
        })
        .run();
      incidentId = Number(result.lastInsertRowid);
    }
    await sendTargetAlert(target, "gfw", {
      title: `🚫 ${target.name} 疑似被墙`,
      body: `${target.host} 连续 ${GFW_CONFIRM_COUNT} 次探测全部超时。单点判定仅供参考，请用国内网络手动验证。`,
      dedupKey: `gfw:open:${incidentId}`,
      dedupWindowSec: 30 * 86_400,
    }, now);
    // 新建事件的 startedAt 就是 now，时长为 0，不会触发升级。
    const startedAt = open?.startedAt ?? now;
    await escalateSustainedIncident(target, "gfw", { id: incidentId, startedAt }, now, () =>
      "多轮 TCP/HTTP/ICMP 探测持续全部超时，单点判定仅供参考",
    );
  } else if (verdict === "ok" && open) {
    db.update(schema.incidents)
      .set({ resolvedAt: now })
      .where(eq(schema.incidents.id, open.id))
      .run();
    await sendTargetAlert(target, "gfw", {
      title: `✅ ${target.name} 可达性恢复`,
      body: `${target.host} 被墙检测恢复正常。`,
      dedupKey: `gfw:resolved:${open.id}`,
      dedupWindowSec: 3600,
    }, now);
  }
}
