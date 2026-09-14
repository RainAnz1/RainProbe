import { existsSync, statfsSync, statSync } from "node:fs";
import packageInfo from "../../package.json";
import { databasePath, sqlite } from "@/lib/db";
import { listBackups } from "@/lib/db/backup";
import { getMigrationRecords } from "@/lib/db/migrate";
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

export function getRuntimeSnapshot(now = Math.floor(Date.now() / 1000)) {
  const migrations = getMigrationRecords(sqlite);
  return {
    generatedAt: now,
    application: {
      version: process.env.APP_VERSION?.trim() || packageInfo.version,
      gitCommit: runtimeCommit(),
      nodeVersion: process.version,
      environment: process.env.NODE_ENV ?? "development",
      processUptimeSeconds: Math.floor(process.uptime()),
      schemaVersion: migrations.at(-1)?.version ?? 0,
    },
    storage: getStorageHealth(),
    worker: getWorkerHealth(now),
    jobs: getJobHealth(now),
  };
}
