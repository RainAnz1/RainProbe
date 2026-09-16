import { createOnlineBackup, listBackups } from "@/lib/db/backup";
import { sqlite, dbType } from "@/lib/db";

export async function runBackupCycle(): Promise<void> {
  if (dbType === "postgres") {
    // PG 模式下内置备份不可用，使用 pg_dump 外部备份
    return;
  }
  if (!sqlite) return;
  const backup = await createOnlineBackup(sqlite);
  console.log(
    `[backup] 已创建 ${backup.name}（${backup.sizeBytes} bytes，schema v${backup.verification.schemaVersion}）`,
  );
  if (backup.pruned.length) console.log(`[backup] 已清理旧备份：${backup.pruned.join(", ")}`);
}

export async function ensureInitialBackup(): Promise<void> {
  if (dbType === "postgres") return;
  if (listBackups().length === 0) await runBackupCycle();
}
