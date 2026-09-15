import { createHash, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, schema, type ProbeNode } from "@/lib/db";

export type { ProbeNode };

export function authenticateAgent(req: Request): ProbeNode | null {
  const header = req.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return null;
  const token = header.slice(7).trim();
  if (!token) return null;
  const hash = hashToken(token);
  const node = db
    .select()
    .from(schema.probeNodes)
    .where(and(eq(schema.probeNodes.tokenHash, hash), eq(schema.probeNodes.enabled, true)))
    .get();
  if (!node) return null;
  const now = Math.floor(Date.now() / 1000);
  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    req.headers.get("x-real-ip") ??
    "";
  db.update(schema.probeNodes)
    .set({ lastSeenAt: now, ipAddress: ip })
    .where(eq(schema.probeNodes.id, node.id))
    .run();
  return node;
}

export function generateNodeId(): string {
  return randomBytes(16).toString("base64url");
}

export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
