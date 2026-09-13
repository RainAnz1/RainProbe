import { eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";

export const WORKER_STALE_AFTER_SECONDS = 150;

export type WorkerHealthStatus = "starting" | "healthy" | "stale";

export interface WorkerHealth {
  status: WorkerHealthStatus;
  lastSeenAt: number | null;
  ageSeconds: number | null;
}

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

/** 验证 SQLite 连接确实可读，而不是只检查 Web 进程是否还在。 */
export function assertDatabaseHealthy(): void {
  db.run(sql`SELECT 1`);
}

export function recordServiceHeartbeat(service: string, details?: Record<string, unknown>): void {
  const ts = nowSec();
  db.insert(schema.serviceHeartbeats)
    .values({ service, ts, details: details ? JSON.stringify(details) : null })
    .onConflictDoUpdate({
      target: schema.serviceHeartbeats.service,
      set: { ts, details: details ? JSON.stringify(details) : null },
    })
    .run();
}

export function getWorkerHealth(now = nowSec()): WorkerHealth {
  const row = db
    .select({ ts: schema.serviceHeartbeats.ts })
    .from(schema.serviceHeartbeats)
    .where(eq(schema.serviceHeartbeats.service, "worker"))
    .get();
  if (!row) return { status: "starting", lastSeenAt: null, ageSeconds: null };
  const ageSeconds = Math.max(0, now - row.ts);
  return {
    status: ageSeconds <= WORKER_STALE_AFTER_SECONDS ? "healthy" : "stale",
    lastSeenAt: row.ts,
    ageSeconds,
  };
}
