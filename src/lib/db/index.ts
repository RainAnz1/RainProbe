import { mkdirSync } from "node:fs";
import Database from "better-sqlite3";
import { drizzle as drizzleSqlite, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { SQL } from "drizzle-orm";
import { getDatabaseConfig, type DatabaseType } from "./config";
import { runMigrations } from "./migrate";
import { getDataDir, getDatabasePath } from "./paths";
import * as sqliteSchema from "./schema.sqlite";

export const dbConfig = getDatabaseConfig();

/** 当前数据库后端类型。 */
export const dbType: DatabaseType = dbConfig.type;

export let sqlite: Database.Database | null = null;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _db: any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _schema: any = sqliteSchema;

function initPostgres(): Promise<void> {
  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const postgres = (require("postgres") as any).default ?? require("postgres");
  const { drizzle } = require("drizzle-orm/postgres-js") as any;
  const pgSchema = require("./schema.pg");
  const { runPgMigrations } = require("./migrate-pg") as any;
  /* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

  const pgClient = postgres(dbConfig.postgresUrl!, {
    max: dbConfig.postgresMaxConnections ?? 20,
    idle_timeout: Math.floor((dbConfig.postgresIdleTimeoutMs ?? 30000) / 1000),
  });
  _db = drizzle(pgClient, { schema: pgSchema });
  // PG 模式下 schema 导出使用 PG 定义，避免布尔值序列化不一致
  _schema = pgSchema;

  return (runPgMigrations as (sql: unknown) => Promise<void>)(pgClient)
    .then(() => {
      console.log("[db] PostgreSQL 迁移完成");
    })
    .catch((err: unknown) => {
      console.error("[db] PostgreSQL 迁移失败:", err);
      throw new Error("PostgreSQL 迁移失败");
    });
}

function initSqlite() {
  const dataDir = getDataDir();
  mkdirSync(dataDir, { recursive: true });

  const sqliteDb = new Database(getDatabasePath());
  sqliteDb.pragma("busy_timeout = 5000");
  sqliteDb.pragma("journal_mode = WAL");
  sqliteDb.pragma("foreign_keys = ON");

  runMigrations(sqliteDb);

  sqlite = sqliteDb;
  _db = drizzleSqlite(sqliteDb, { schema: sqliteSchema });
  // better-sqlite3 Drizzle 驱动没有 execute()，但 PG 驱动有。
  // 补一个 polyfill 让两种后端共用同一份查询代码。
  if (typeof _db.execute !== "function") {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    _db.execute = (query: SQL) => Promise.resolve((_db as any).run(query));
  }
  return Promise.resolve();
}

/** SQLite 同步完成初始化，PG 必须等全部迁移成功后才能就绪。 */
export const dbReady = dbType === "postgres" ? initPostgres() : initSqlite();
// Web 可能在首次请求前就收到迁移失败。立即注册处理器，保留原 Promise 的拒绝状态供调用方检查。
void dbReady.catch(() => undefined);

/**
 * 数据库实例类型。以 SQLite schema 推导行类型（两者结构相同），
 * 扩展 `execute` 方法兼容 PG（BetterSQLite3Database 在运行时也有该方法）。
 */
type DbInstance = BetterSQLite3Database<typeof sqliteSchema> & {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  execute: (query: SQL) => Promise<any>;
};
export const db: DbInstance = _db;
/**
 * 当前后端对应的 Drizzle schema：
 * SQLite 模式 → schema.sqlite.ts 的列定义（integer mode: boolean → 0/1），
 * PG 模式 → schema.pg.ts 的列定义（boolean → TRUE/FALSE）。
 * TypeScript 类型始终沿用 SQLite schema 的推导结果（两者结构相同）。
 */
export const schema: typeof sqliteSchema = _schema;

export type Target = typeof sqliteSchema.targets.$inferSelect;
export type NewTarget = typeof sqliteSchema.targets.$inferInsert;
export type TargetTag = typeof sqliteSchema.targetTags.$inferSelect;
