import { createOnlineBackup, listBackups } from "@/lib/db/backup";
import { sqlite } from "@/lib/db";

export async function runBackupCycle(): Promise<void> {
  const backup = await createOnlineBackup(sqlite);
  console.log(
    `[backup] 已创建 ${backup.name}（${backup.sizeBytes} bytes，schema v${backup.verification.schemaVersion}）`,
  );
  if (backup.pruned.length) console.log(`[backup] 已清理旧备份：${backup.pruned.join(", ")}`);
}

export async function ensureInitialBackup(): Promise<void> {
  if (listBackups().length === 0) await runBackupCycle();
}
