import { eq, gt, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";

export const WORKER_STALE_AFTER_SECONDS = 150;

export const JOB_DEFINITIONS = [
  { name: "probe", label: "延迟探测", schedule: "每 5 分钟", staleAfterSeconds: 15 * 60 },
  { name: "ssl", label: "SSL 检查", schedule: "每日 04:00", staleAfterSeconds: 27 * 60 * 60 },
  { name: "gfw", label: "被墙辅助检查", schedule: "每 30 分钟", staleAfterSeconds: 2 * 60 * 60 },
  { name: "routes", label: "亚太节点延迟", schedule: "每 6 小时", staleAfterSeconds: 14 * 60 * 60 },
  { name: "maintenance", label: "数据维护", schedule: "每小时", staleAfterSeconds: 3 * 60 * 60 },
  { name: "backup", label: "SQLite 备份", schedule: "每日 03:00", staleAfterSeconds: 27 * 60 * 60 },
  { name: "host", label: "主机指标", schedule: "每分钟", staleAfterSeconds: 5 * 60 },
] as const;

export type JobName = (typeof JOB_DEFINITIONS)[number]["name"];
export type JobHealthStatus =
  | "disabled"
  | "pending"
  | "running"
  | "healthy"
  | "failing"
  | "overdue";
export type WorkerHealthStatus = "starting" | "healthy" | "stale";

export interface WorkerHealth {
  status: WorkerHealthStatus;
  lastSeenAt: number | null;
  ageSeconds: number | null;
  failingJobs: number;
  consecutiveFailures: number;
}

export interface JobHealth {
  name: JobName;
  label: string;
  schedule: string;
  status: JobHealthStatus;
  lastStartedAt: number | null;
  lastSuccessAt: number | null;
  lastFailureAt: number | null;
  lastDurationMs: number | null;
  consecutiveFailures: number;
  lastError: string | null;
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

export function recordJobStarted(name: JobName, startedAt = nowSec()): void {
  db.insert(schema.jobStatuses)
    .values({ name, lastStartedAt: startedAt })
    .onConflictDoUpdate({
      target: schema.jobStatuses.name,
      set: { lastStartedAt: startedAt },
    })
    .run();
}

export function recordJobSucceeded(
  name: JobName,
  startedAt: number,
  finishedAt = nowSec(),
): void {
  const durationMs = Math.max(0, finishedAt - startedAt) * 1000;
  db.insert(schema.jobStatuses)
    .values({
      name,
      lastStartedAt: startedAt,
      lastSuccessAt: finishedAt,
      lastDurationMs: durationMs,
      consecutiveFailures: 0,
      lastError: null,
    })
    .onConflictDoUpdate({
      target: schema.jobStatuses.name,
      set: {
        lastStartedAt: startedAt,
        lastSuccessAt: finishedAt,
        lastDurationMs: durationMs,
        consecutiveFailures: 0,
        lastError: null,
      },
    })
    .run();
}

export function recordJobFailed(
  name: JobName,
  startedAt: number,
  error: unknown,
  finishedAt = nowSec(),
): void {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
  const durationMs = Math.max(0, finishedAt - startedAt) * 1000;
  db.insert(schema.jobStatuses)
    .values({
      name,
      lastStartedAt: startedAt,
      lastFailureAt: finishedAt,
      lastDurationMs: durationMs,
      consecutiveFailures: 1,
      lastError: message,
    })
    .onConflictDoUpdate({
      target: schema.jobStatuses.name,
      set: {
        lastStartedAt: startedAt,
        lastFailureAt: finishedAt,
        lastDurationMs: durationMs,
        consecutiveFailures: sql`${schema.jobStatuses.consecutiveFailures} + 1`,
        lastError: message,
      },
    })
    .run();
}

export function classifyJobStatus(
  row: Pick<
    JobHealth,
    "lastStartedAt" | "lastSuccessAt" | "lastFailureAt" | "consecutiveFailures"
  >,
  now: number,
  staleAfterSeconds: number,
): JobHealthStatus {
  if (row.consecutiveFailures > 0) return "failing";
  const lastFinishedAt = Math.max(row.lastSuccessAt ?? 0, row.lastFailureAt ?? 0);
  if (row.lastStartedAt && row.lastStartedAt > lastFinishedAt) {
    return now - row.lastStartedAt <= 10 * 60 ? "running" : "overdue";
  }
  if (!row.lastSuccessAt) return "pending";
  return now - row.lastSuccessAt > staleAfterSeconds ? "overdue" : "healthy";
}

export function getJobHealth(now = nowSec()): JobHealth[] {
  const rows = new Map(
    db
      .select()
      .from(schema.jobStatuses)
      .all()
      .map((row) => [row.name, row]),
  );
  return JOB_DEFINITIONS.map((definition) => {
    const row = rows.get(definition.name);
    const values = {
      lastStartedAt: row?.lastStartedAt ?? null,
      lastSuccessAt: row?.lastSuccessAt ?? null,
      lastFailureAt: row?.lastFailureAt ?? null,
      lastDurationMs: row?.lastDurationMs ?? null,
      consecutiveFailures: row?.consecutiveFailures ?? 0,
      lastError: row?.lastError ?? null,
    };
    return {
      name: definition.name,
      label: definition.label,
      schedule: definition.schedule,
      status:
        definition.name === "backup" && process.env.BACKUP_ENABLED === "false"
          ? "disabled"
          : classifyJobStatus(values, now, definition.staleAfterSeconds),
      ...values,
    };
  });
}

export function getWorkerHealth(now = nowSec()): WorkerHealth {
  const row = db
    .select({ ts: schema.serviceHeartbeats.ts })
    .from(schema.serviceHeartbeats)
    .where(eq(schema.serviceHeartbeats.service, "worker"))
    .get();
  const failures = db
    .select({
      name: schema.jobStatuses.name,
      consecutiveFailures: schema.jobStatuses.consecutiveFailures,
    })
    .from(schema.jobStatuses)
    .where(gt(schema.jobStatuses.consecutiveFailures, 0))
    .all()
    .filter((item) => item.name !== "backup" || process.env.BACKUP_ENABLED !== "false");
  const failureSummary = {
    failingJobs: failures.length,
    consecutiveFailures: failures.reduce(
      (maximum, item) => Math.max(maximum, item.consecutiveFailures),
      0,
    ),
  };
  if (!row) {
    return { status: "starting", lastSeenAt: null, ageSeconds: null, ...failureSummary };
  }
  const ageSeconds = Math.max(0, now - row.ts);
  return {
    status: ageSeconds <= WORKER_STALE_AFTER_SECONDS ? "healthy" : "stale",
    lastSeenAt: row.ts,
    ageSeconds,
    ...failureSummary,
  };
}
