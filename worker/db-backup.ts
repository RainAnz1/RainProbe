import { runBackupCycle } from "@/lib/jobs/backup";

runBackupCycle().catch((error) => {
  console.error("[backup] 创建失败:", error);
  process.exit(1);
});
