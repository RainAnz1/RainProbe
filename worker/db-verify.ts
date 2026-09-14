import { resolveBackupPath, verifyDatabaseFile } from "@/lib/db/backup";

const name = process.argv[2];
if (!name) {
  console.error("用法：npm run db:verify -- <backup-name>");
  process.exit(2);
}

const verification = verifyDatabaseFile(resolveBackupPath(name));
console.log(JSON.stringify(verification, null, 2));
if (!verification.ok) process.exit(1);
