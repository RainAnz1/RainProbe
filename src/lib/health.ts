import { eq, gt, sql } from "drizzle-orm";
import { db, dbReady, schema } from "@/lib/db";
import { readProbeSettings } from "@/lib/probe-settings";

export const WORKER_STALE_AFTER_SECONDS = 150;

export const JOB_DEFINITIONS = [
  { name: "probe", label: "延迟探测" },
  { name: "ssl", label: "SSL 检查", schedule: "每日 04:00", staleAfterSeconds: 27 * 60 * 60 },
  { name: "ssl-initial", label: "SSL 首检与复查", schedule: "每 5 分钟", staleAfterSeconds: 15 * 60 },
  { name: "gfw", label: "被墙辅助检查", schedule: "每 30 分钟", staleAfterSeconds: 2 * 60 * 60 },
  { name: "maintenance", label: "数据维护", schedule: "每小时", staleAfterSeconds: 3 * 60 * 60 },
] as const;

export type JobName = (typeof JOB_DEFINITIONS)[number]["name"];
export type JobHealthStatus =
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

/** 心跳反映进程存活，任务状态反映探测和调度是否正常。 */
export function getMonitoringHealth(
  worker: Pick<WorkerHealth, "status" | "failingJobs">,
  jobs: ReadonlyArray<Pick<JobHealth, "status">>,
): "healthy" | "degraded" | "unhealthy" {
  if (worker.status === "stale") return "unhealthy";
  if (worker.status === "starting" || worker.failingJobs > 0) return "degraded";
  return jobs.some((job) => job.status === "failing" || job.status === "overdue")
    ? "degraded"
    : "healthy";
}

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

/** 旧库即使能读取心跳，迁移尚未成功时也不能对外报告就绪。 */
export async function assertDatabaseHealthy(): Promise<void> {
  await dbReady;
  await db.select().from(schema.serviceHeartbeats).limit(1);
}

export async function recordServiceHeartbeat(service: string, details?: Record<string, unknown>): Promise<void> {
  const ts = nowSec();
  await db.insert(schema.serviceHeartbeats)
    .values({ service, ts, details: details ? JSON.stringify(details) : null })
    .onConflictDoUpdate({
      target: schema.serviceHeartbeats.service,
      set: { ts, details: details ? JSON.stringify(details) : null },
    });
}

export async function recordJobStarted(name: JobName, startedAt = nowSec()): Promise<void> {
  await db.insert(schema.jobStatuses)
    .values({ name, lastStartedAt: startedAt })
    .onConflictDoUpdate({
      target: schema.jobStatuses.name,
      set: { lastStartedAt: startedAt },
    });
}

export async function recordJobSucceeded(
  name: JobName,
  startedAt: number,
  finishedAt = nowSec(),
): Promise<void> {
  const durationMs = Math.max(0, finishedAt - startedAt) * 1000;
  await db.insert(schema.jobStatuses)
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
    });
}

export async function recordJobFailed(
  name: JobName,
  startedAt: number,
  error: unknown,
  finishedAt = nowSec(),
): Promise<void> {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
  const durationMs = Math.max(0, finishedAt - startedAt) * 1000;
  await db.insert(schema.jobStatuses)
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
    });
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

export async function getJobHealth(now = nowSec()): Promise<JobHealth[]> {
  await dbReady;
  type JobStatusRow = typeof schema.jobStatuses.$inferSelect;
  const allRows: JobStatusRow[] = await db
    .select()
    .from(schema.jobStatuses);
  const rows = new Map(allRows.map((row: JobStatusRow) => [row.name, row] as const));
  const { intervalMinutes } = readProbeSettings();
  return JOB_DEFINITIONS.map((definition) => {
    const { schedule, staleAfterSeconds } = definition.name === "probe"
      ? { schedule: `每 ${intervalMinutes} 分钟`, staleAfterSeconds: (intervalMinutes + 3) * 60 }
      : definition;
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
      schedule,
      status: classifyJobStatus(values, now, staleAfterSeconds),
      ...values,
    };
  });
}

export async function getWorkerHealth(now = nowSec()): Promise<WorkerHealth> {
  await dbReady;
  const [row] = await db
    .select({ ts: schema.serviceHeartbeats.ts })
    .from(schema.serviceHeartbeats)
    .where(eq(schema.serviceHeartbeats.service, "worker"))
    .limit(1);
  type FailRow = { name: string; consecutiveFailures: number };
  const failureRows: FailRow[] = await db
    .select({
      name: schema.jobStatuses.name,
      consecutiveFailures: schema.jobStatuses.consecutiveFailures,
    })
    .from(schema.jobStatuses)
    .where(gt(schema.jobStatuses.consecutiveFailures, 0));
  const failures = failureRows.filter((item) => JOB_DEFINITIONS.some((job) => job.name === item.name));
  const failureSummary = {
    failingJobs: failures.length,
    consecutiveFailures: failures.reduce(
      (maximum: number, item: FailRow) => Math.max(maximum, item.consecutiveFailures),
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
