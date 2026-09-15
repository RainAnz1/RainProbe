import { db, schema } from "@/lib/db";

export const dynamic = "force-dynamic";

const NODE_ONLINE_SECONDS = 300;

export async function GET() {
  const now = Math.floor(Date.now() / 1000);
  const nodes = db.select().from(schema.probeNodes).all();
  return Response.json({
    nodes: nodes.map((n) => ({
      id: n.id,
      name: n.name,
      region: n.region,
      isp: n.isp,
      isBuiltin: n.isBuiltin,
      enabled: n.enabled,
      lastSeenAt: n.lastSeenAt,
      registeredAt: n.registeredAt,
      ipAddress: n.ipAddress,
      version: n.version,
      isOnline: n.enabled && n.lastSeenAt != null && n.lastSeenAt > now - NODE_ONLINE_SECONDS,
    })),
  });
}
