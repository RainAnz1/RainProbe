import { existsSync, statfsSync, statSync } from "node:fs";
import packageInfo from "../../package.json";
import { databasePath, dbType, sqlite } from "@/lib/db";
import { listBackups } from "@/lib/db/backup";
import { getMigrationRecords } from "@/lib/db/migrate";
import { PG_CURRENT_SCHEMA_VERSION } from "@/lib/db/migrate-pg";
import { getBackupDir, getDataDir } from "@/lib/db/paths";
import { getJobHealth, getWorkerHealth } from "@/lib/health";

export type StorageHealthStatus = "healthy" | "warning" | "critical" | "unavailable";

export interface StorageHealth {
  status: StorageHealthStatus;
  totalBytes: number | null;
  freeBytes: number | null;
  usedPercent: number | null;
  databaseBytes: number;
  backupBytes: number;
  backupCount: number;
  latestBackupAt: number | null;
  error: string | null;
}

function fileSize(filePath: string): number {
  return existsSync(filePath) ? statSync(filePath).size : 0;
}

export function classifyStorageHealth(totalBytes: number, freeBytes: number): StorageHealthStatus {
  const freePercent = totalBytes > 0 ? (freeBytes / totalBytes) * 100 : 0;
  if (freeBytes < 1024 ** 3 || freePercent < 5) return "critical";
  if (freeBytes < 5 * 1024 ** 3 || freePercent < 15) return "warning";
  return "healthy";
}

export function getStorageHealth(): StorageHealth {
  if (dbType === "postgres") {
    return {
      status: "healthy",
      totalBytes: null,
      freeBytes: null,
      usedPercent: null,
      databaseBytes: 0,
      backupBytes: 0,
      backupCount: 0,
      latestBackupAt: null,
      error: null,
    };
  }
  try {
    const filesystem = statfsSync(getDataDir());
    const totalBytes = filesystem.blocks * filesystem.bsize;
    const freeBytes = filesystem.bavail * filesystem.bsize;
    const backups = listBackups(getBackupDir());
    const databaseBytes = [databasePath, `${databasePath}-wal`, `${databasePath}-shm`]
      .map(fileSize)
      .reduce((total, size) => total + size, 0);
    return {
      status: classifyStorageHealth(totalBytes, freeBytes),
      totalBytes,
      freeBytes,
      usedPercent: totalBytes > 0 ? ((totalBytes - freeBytes) / totalBytes) * 100 : null,
      databaseBytes,
      backupBytes: backups.reduce((total, backup) => total + backup.sizeBytes, 0),
      backupCount: backups.length,
      latestBackupAt: backups[0]?.createdAt ?? null,
      error: null,
    };
  } catch (error) {
    return {
      status: "unavailable",
      totalBytes: null,
      freeBytes: null,
      usedPercent: null,
      databaseBytes: 0,
      backupBytes: 0,
      backupCount: 0,
      latestBackupAt: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function runtimeCommit(): string {
  const value = process.env.GIT_COMMIT?.trim();
  return value ? value.slice(0, 12) : "unknown";
}

export async function getRuntimeSnapshot(now = Math.floor(Date.now() / 1000)) {
  // SQLite：从数据库查询实际已应用的迁移版本
  // PG：迁移在启动时已执行，使用代码定义的版本号
  const schemaVersion = sqlite
    ? (getMigrationRecords(sqlite).at(-1)?.version ?? 0)
    : PG_CURRENT_SCHEMA_VERSION;
  return {
    generatedAt: now,
    application: {
      version: process.env.APP_VERSION?.trim() || packageInfo.version,
      gitCommit: runtimeCommit(),
      nodeVersion: process.version,
      environment: process.env.NODE_ENV ?? "development",
      processUptimeSeconds: Math.floor(process.uptime()),
      schemaVersion,
    },
    storage: getStorageHealth(),
    worker: await getWorkerHealth(now),
    jobs: await getJobHealth(now),
  };
}
