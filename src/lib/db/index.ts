import { mkdirSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { runMigrations } from "./migrate";
import * as schema from "./schema";

const dataDir = process.env.DATA_DIR ?? path.join(process.cwd(), "data");
mkdirSync(dataDir, { recursive: true });

const sqlite = new Database(path.join(dataDir, "server-ssl.db"));
// 先设置锁等待，再切换 WAL；Next 构建与运行时可能有多个进程同时初始化数据库。
sqlite.pragma("busy_timeout = 5000");
sqlite.pragma("journal_mode = WAL");
sqlite.pragma("foreign_keys = ON");

runMigrations(sqlite);

export const db = drizzle(sqlite, { schema });
export { schema };
export type Target = typeof schema.targets.$inferSelect;
export type NewTarget = typeof schema.targets.$inferInsert;
