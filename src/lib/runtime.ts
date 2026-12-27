import packageInfo from "../../package.json";
import { dbReady, sqlite } from "@/lib/db";
import { getMigrationRecords } from "@/lib/db/migrate";
import { PG_CURRENT_SCHEMA_VERSION } from "@/lib/db/migrate-pg";
import { getJobHealth, getWorkerHealth } from "@/lib/health";

function runtimeCommit(): string {
  const value = process.env.GIT_COMMIT?.trim();
  return value ? value.slice(0, 12) : "unknown";
}

export async function getRuntimeSnapshot(now = Math.floor(Date.now() / 1000)) {
  await dbReady;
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
    worker: await getWorkerHealth(now),
    jobs: await getJobHealth(now),
  };
}
