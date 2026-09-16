import { db, schema } from "@/lib/db";
import { isAuthorizedMutation } from "@/lib/auth";
import { generateNodeId, generateToken, hashToken } from "@/lib/agent-auth";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!(await isAuthorizedMutation(req))) {
    return Response.json({ error: "未授权" }, { status: 401 });
  }
  let body: { name?: string; region?: string; isp?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  const name = (body.name ?? "").trim();
  if (!name) {
    return Response.json({ error: "name is required" }, { status: 400 });
  }
  if (name.length > 64) {
    return Response.json({ error: "name too long (max 64)" }, { status: 400 });
  }
  const region = (body.region ?? "").trim();
  const isp = (body.isp ?? "").trim();

  const nodeId = generateNodeId();
  const token = generateToken();
  const tokenHash = hashToken(token);
  const now = Math.floor(Date.now() / 1000);

  await db.insert(schema.probeNodes)
    .values({
      id: nodeId,
      name,
      region,
      isp,
      tokenHash,
      isBuiltin: false,
      enabled: true,
      registeredAt: now,
      lastSeenAt: now,
    });

  return Response.json({ nodeId, token, name });
}
