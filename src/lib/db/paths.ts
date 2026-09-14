import path from "node:path";

export function getDataDir(): string {
  return path.resolve(
    /* turbopackIgnore: true */ process.env.DATA_DIR ?? path.join(process.cwd(), "data"),
  );
}

export function getDatabasePath(): string {
  return path.join(getDataDir(), "server-ssl.db");
}

export function getBackupDir(): string {
  return path.resolve(
    /* turbopackIgnore: true */ process.env.BACKUP_DIR ?? path.join(getDataDir(), "backups"),
  );
}
