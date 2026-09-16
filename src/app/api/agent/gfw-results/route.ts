import { and, eq, gte } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { authenticateAgent } from "@/lib/agent-auth";

export const dynamic = "force-dynamic";

const CLOCK_SKEW_LIMIT = 300;
const DEDUP_WINDOW = 60;

interface AgentGfwResult {
  targetId: number;
  verdict: string;
  evidence: unknown;
  agentTs: number;
}

export async function POST(req: Request) {
  const node = await authenticateAgent(req);
  if (!node) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  let body: { results?: AgentGfwResult[] };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  if (!Array.isArray(body.results) || body.results.length === 0) {
    return Response.json({ error: "results array required" }, { status: 400 });
  }
  if (body.results.length > 500) {
    return Response.json({ error: "too many results (max 500)" }, { status: 400 });
  }

  const now = Math.floor(Date.now() / 1000);
  const targetIds = new Set(
    (await db.select({ id: schema.targets.id }).from(schema.targets)).map((t: { id: number }) => t.id),
  );

  let accepted = 0;
  let rejected = 0;

  const validVerdicts = new Set(["ok", "server_down", "suspected_blocked", "confirmed_blocked", "unknown"]);

  for (const r of body.results) {
    if (!targetIds.has(r.targetId)) {
      rejected++;
      continue;
    }
    if (!validVerdicts.has(r.verdict)) {
      rejected++;
      continue;
    }
    if (typeof r.agentTs === "number" && Math.abs(r.agentTs - now) > CLOCK_SKEW_LIMIT) {
      rejected++;
      continue;
    }
    const [existing] = await db
      .select({ id: schema.gfwChecks.id })
      .from(schema.gfwChecks)
      .where(
        and(
          eq(schema.gfwChecks.targetId, r.targetId),
          eq(schema.gfwChecks.nodeId, node.id),
          gte(schema.gfwChecks.ts, now - DEDUP_WINDOW),
        ),
      )
      .limit(1);
    if (existing) {
      rejected++;
      continue;
    }
    await db.insert(schema.gfwChecks)
      .values({
        targetId: r.targetId,
        ts: now,
        verdict: r.verdict,
        evidence: r.evidence ? JSON.stringify(r.evidence) : null,
        nodeId: node.id,
      });
    accepted++;
  }

  return Response.json({ accepted, rejected, serverTime: now });
}
