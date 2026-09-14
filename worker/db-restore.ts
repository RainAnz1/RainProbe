import { restoreDatabaseFromBackup } from "@/lib/db/backup";

const name = process.argv.find((arg) => arg.endsWith(".sqlite"));
const confirmOffline = process.argv.includes("--confirm-offline");
if (!name) {
  console.error("用法：npm run db:restore -- <backup-name> --confirm-offline");
  process.exit(2);
}

restoreDatabaseFromBackup({ name, confirmOffline })
  .then((result) => console.log(JSON.stringify(result, null, 2)))
  .catch((error) => {
    console.error("[restore] 恢复失败:", error);
    process.exit(1);
  });
