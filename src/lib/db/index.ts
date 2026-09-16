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
export let databasePath = "";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _db: any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _schema: any = sqliteSchema;

/**
 * PG 模式就绪 promise。SQLite 同步初始化完毕直接 resolve，
 * PG 需要等待异步迁移完成后才能安全执行查询。
 * worker、API handler 等入口在首次使用前 `await dbReady`。
 */
let _dbReadyResolve: () => void;
export const dbReady: Promise<void> = new Promise((resolve) => {
  _dbReadyResolve = resolve;
});

function initPostgres() {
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

  // 异步执行迁移，完成后标记就绪
  (runPgMigrations as (sql: unknown) => Promise<void>)(pgClient)
    .then(() => {
      console.log("[db] PostgreSQL 迁移完成");
      _dbReadyResolve();
    })
    .catch((err: unknown) => {
      console.error("[db] PostgreSQL 迁移失败:", err);
      // 迁移失败仍然标记就绪，让后续查询暴露错误而不是永远挂起
      _dbReadyResolve();
    });
}

function initSqlite() {
  const dataDir = getDataDir();
  mkdirSync(dataDir, { recursive: true });

  databasePath = getDatabasePath();
  const sqliteDb = new Database(databasePath);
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
  _dbReadyResolve();
}

if (dbType === "postgres") {
  initPostgres();
} else {
  initSqlite();
}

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
export type ProbeNode = typeof sqliteSchema.probeNodes.$inferSelect;
export type TargetTag = typeof sqliteSchema.targetTags.$inferSelect;
