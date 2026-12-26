#!/usr/bin/env npx tsx
/** DATABASE_URL=... npm run db:migrate-to-postgres -- [sqlite-path] */
import Database from "better-sqlite3";
import postgres from "postgres";
import { runPgMigrations } from "../src/lib/db/migrate-pg";
import { copyData, sourceTables } from "./pg-import";

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("需要设置 DATABASE_URL 环境变量");
  const path = process.argv[2] ?? `${process.env.DATA_DIR ?? "data"}/server-ssl.db`;
  const source = new Database(path, { readonly: true, fileMustExist: true });
  try {
    // 同一个只读快照用于预检、逐表迭代及行数核对，不切换源库的日志模式。
    source.exec("BEGIN");
    const tables = sourceTables(source);
    const sql = postgres(url, { max: 1 });
    try {
      await runPgMigrations(sql);
      const report = await sql.begin((tx) => copyData(source, tx, tables));
      for (const { table, added } of report) console.log(`${table} 新增 ${added} 行`);
      console.log("迁移完成，全部导入表的行数已核对。");
    } finally {
      await sql.end();
    }
  } finally {
    source.close();
  }
}

main().catch((error: unknown) => {
  console.error("迁移失败", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
