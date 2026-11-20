import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { CURRENT_SCHEMA_VERSION } from "./migrate";
import { getBackupDir, getDatabasePath } from "./paths";

const BACKUP_NAME_RE = /^server-ssl-(?:pre-restore-)?\d{8}T\d{9}Z\.sqlite$/;
const REQUIRED_TABLES = ["targets", "probe_results", "incidents"] as const;

export interface BackupInfo {
  name: string;
  sizeBytes: number;
  createdAt: number;
}

export interface BackupVerification {
  ok: boolean;
  integrity: string[];
  foreignKeyViolations: number;
  schemaVersion: number;
  counts: Record<(typeof REQUIRED_TABLES)[number], number> | null;
  error: string | null;
}

export interface CreatedBackup extends BackupInfo {
  verification: BackupVerification;
  pruned: string[];
}

function timestampName(now: Date, prefix = ""): string {
  // 不使用字符类正则，避免 Tailwind 内容扫描把它误识别成任意属性 class。
  const timestamp = now.toISOString().replaceAll("-", "").replaceAll(":", "").replace(".", "");
  return `server-ssl-${prefix}${timestamp}.sqlite`;
}

export function backupRetention(value = process.env.BACKUP_RETENTION): number {
  const parsed = Number(value ?? 14);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 365 ? parsed : 14;
}

export function resolveBackupPath(name: string, backupDir = getBackupDir()): string {
  if (!BACKUP_NAME_RE.test(name) || path.basename(name) !== name) {
    throw new Error("备份文件名无效");
  }
  const root = path.resolve(backupDir);
  const resolved = path.resolve(root, name);
  if (path.dirname(resolved) !== root) throw new Error("备份路径越界");
  return resolved;
}

export function listBackups(backupDir = getBackupDir()): BackupInfo[] {
  if (!existsSync(backupDir)) return [];
  return readdirSync(backupDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && BACKUP_NAME_RE.test(entry.name))
    .map((entry) => {
      const stat = statSync(resolveBackupPath(entry.name, backupDir));
      return {
        name: entry.name,
        sizeBytes: stat.size,
        createdAt: Math.floor(stat.mtimeMs / 1000),
      };
    })
    .sort((a, b) => b.createdAt - a.createdAt || b.name.localeCompare(a.name));
}

function pragmaValues(rows: unknown[]): string[] {
  return rows.map((row) => {
    if (!row || typeof row !== "object") return String(row);
    return String(Object.values(row)[0]);
  });
}

/** 只读执行完整一致性、外键、关键表和迁移版本检查，不会触发迁移或修改文件。 */
export function verifyDatabaseFile(filePath: string): BackupVerification {
  let sqlite: Database.Database | null = null;
  try {
    sqlite = new Database(filePath, { readonly: true, fileMustExist: true });
    const integrity = pragmaValues(sqlite.pragma("integrity_check") as unknown[]);
    const foreignKeyViolations = (sqlite.pragma("foreign_key_check") as unknown[]).length;
    const tables = new Set(
      (
        sqlite
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all() as Array<{ name: string }>
      ).map((row) => row.name),
    );
    const missing = REQUIRED_TABLES.filter((table) => !tables.has(table));
    if (missing.length) {
      throw new Error(`缺少关键表：${missing.join(", ")}`);
    }

    const schemaVersion = tables.has("schema_migrations")
      ? Number(
          (
            sqlite.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as {
              version: number;
            }
          ).version,
        )
      : 0;
    if (schemaVersion > CURRENT_SCHEMA_VERSION) {
      throw new Error(
        `备份结构版本 ${schemaVersion} 高于当前应用支持的 ${CURRENT_SCHEMA_VERSION}`,
      );
    }

    const counts = Object.fromEntries(
      REQUIRED_TABLES.map((table) => [
        table,
        Number((sqlite?.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count),
      ]),
    ) as BackupVerification["counts"];
    const ok = integrity.length === 1 && integrity[0].toLowerCase() === "ok" && foreignKeyViolations === 0;
    return {
      ok,
      integrity,
      foreignKeyViolations,
      schemaVersion,
      counts,
      error: ok ? null : "SQLite 完整性或外键检查未通过",
    };
  } catch (error) {
    return {
      ok: false,
      integrity: [],
      foreignKeyViolations: 0,
      schemaVersion: 0,
      counts: null,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    sqlite?.close();
  }
}

function pruneBackups(backupDir: string, retention: number): string[] {
  const expired = listBackups(backupDir).slice(retention);
  const removed: string[] = [];
  for (const backup of expired) {
    const target = resolveBackupPath(backup.name, backupDir);
    try {
      rmSync(target);
      removed.push(backup.name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return removed;
}

/**
 * 清除备份目录中所有遗留的 .partial-*-shm / .partial-*-wal 附属文件。
 * 这些文件只在进程异常退出时残留；常规流程已在成功和失败路径中各自清理，
 * 本函数负责处理历史遗留的孤儿文件（每次 createOnlineBackup 时顺带扫一遍）。
 */
export function pruneOrphanedSidecars(backupDir: string): string[] {
  if (!existsSync(backupDir)) return [];
  const removed: string[] = [];
  for (const entry of readdirSync(backupDir, { withFileTypes: true })) {
    if (
      entry.isFile() &&
      entry.name.includes(".partial-") &&
      (entry.name.endsWith("-shm") || entry.name.endsWith("-wal"))
    ) {
      try {
        rmSync(path.join(backupDir, entry.name));
        removed.push(entry.name);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  }
  return removed;
}

export async function createOnlineBackup(
  sqlite: Database.Database,
  options: {
    backupDir?: string;
    retention?: number;
    now?: Date;
    prefix?: "" | "pre-restore-";
    prune?: boolean;
  } = {},
): Promise<CreatedBackup> {
  const backupDir = path.resolve(/* turbopackIgnore: true */ options.backupDir ?? getBackupDir());
  const retention = options.retention ?? backupRetention();
  mkdirSync(backupDir, { recursive: true });
  // 清除历史遗留的孤儿附属文件（每次备份时顺带扫一遍，开销极小）。
  pruneOrphanedSidecars(backupDir);

  let now = options.now ?? new Date();
  let name = timestampName(now, options.prefix);
  while (existsSync(resolveBackupPath(name, backupDir))) {
    now = new Date(now.getTime() + 1);
    name = timestampName(now, options.prefix);
  }
  const destination = resolveBackupPath(name, backupDir);
  const partial = `${destination}.partial-${process.pid}`;
  try {
    await sqlite.backup(partial);
    const verification = verifyDatabaseFile(partial);
    if (!verification.ok) {
      throw new Error(`备份校验失败：${verification.error ?? verification.integrity.join(", ")}`);
    }
    renameSync(partial, destination);
    // SQLite backup() 有时会在目标旁生成 -shm/-wal 附属文件；成功后清除，
    // 否则它们不在 BACKUP_NAME_RE 匹配范围内，pruneBackups 永远扫不到。
    rmSync(`${partial}-shm`, { force: true });
    rmSync(`${partial}-wal`, { force: true });
    const stat = statSync(destination);
    const pruned = options.prune === false ? [] : pruneBackups(backupDir, retention);
    return {
      name,
      sizeBytes: stat.size,
      createdAt: Math.floor(stat.mtimeMs / 1000),
      verification,
      pruned,
    };
  } catch (error) {
    rmSync(partial, { force: true });
    rmSync(`${partial}-shm`, { force: true });
    rmSync(`${partial}-wal`, { force: true });
    throw error;
  }
}

function moveIfExists(source: string, destination: string): void {
  if (existsSync(source)) renameSync(source, destination);
}

function removeIfExists(target: string): void {
  rmSync(target, { force: true });
}

/**
 * 离线恢复：先校验备份，再为当前库生成一致性快照，最后原子替换数据库。
 * 调用方必须先停止 Web 与 worker；confirmOffline 防止误调用。
 */
export async function restoreDatabaseFromBackup(options: {
  name: string;
  confirmOffline: boolean;
  backupDir?: string;
  databasePath?: string;
  now?: Date;
}): Promise<{ restoredFrom: string; preRestoreBackup: string | null; verification: BackupVerification }> {
  if (!options.confirmOffline) {
    throw new Error("恢复只允许离线执行，请先停止 Web/worker 并传入 --confirm-offline");
  }
  const backupDir = path.resolve(options.backupDir ?? getBackupDir());
  const databasePath = path.resolve(options.databasePath ?? getDatabasePath());
  const sourcePath = resolveBackupPath(options.name, backupDir);
  const sourceVerification = verifyDatabaseFile(sourcePath);
  if (!sourceVerification.ok) {
    throw new Error(`拒绝恢复无效备份：${sourceVerification.error ?? "完整性检查失败"}`);
  }

  mkdirSync(path.dirname(databasePath), { recursive: true });
  const suffix = `${process.pid}-${Date.now()}`;
  const stagedPath = `${databasePath}.restore-${suffix}`;
  const replacedPath = `${databasePath}.replaced-${suffix}`;
  let preRestoreBackup: string | null = null;
  let source: Database.Database | null = null;
  try {
    if (existsSync(databasePath)) {
      const current = new Database(databasePath, { readonly: true, fileMustExist: true });
      try {
        const snapshot = await createOnlineBackup(current, {
          backupDir,
          now: options.now,
          prefix: "pre-restore-",
          prune: false,
        });
        preRestoreBackup = snapshot.name;
      } finally {
        current.close();
      }
    }

    source = new Database(sourcePath, { readonly: true, fileMustExist: true });
    await source.backup(stagedPath);
    source.close();
    source = null;
    const stagedVerification = verifyDatabaseFile(stagedPath);
    if (!stagedVerification.ok) throw new Error("恢复暂存库校验失败");

    moveIfExists(databasePath, replacedPath);
    moveIfExists(`${databasePath}-wal`, `${replacedPath}-wal`);
    moveIfExists(`${databasePath}-shm`, `${replacedPath}-shm`);
    try {
      renameSync(stagedPath, databasePath);
      const finalVerification = verifyDatabaseFile(databasePath);
      if (!finalVerification.ok) throw new Error("恢复后的数据库校验失败");
      removeIfExists(replacedPath);
      removeIfExists(`${replacedPath}-wal`);
      removeIfExists(`${replacedPath}-shm`);
      return { restoredFrom: options.name, preRestoreBackup, verification: finalVerification };
    } catch (error) {
      removeIfExists(databasePath);
      moveIfExists(replacedPath, databasePath);
      moveIfExists(`${replacedPath}-wal`, `${databasePath}-wal`);
      moveIfExists(`${replacedPath}-shm`, `${databasePath}-shm`);
      throw error;
    }
  } finally {
    source?.close();
    removeIfExists(stagedPath);
  }
}
