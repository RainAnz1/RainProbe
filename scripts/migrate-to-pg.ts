#!/usr/bin/env npx tsx
/**
 * SQLite → PostgreSQL 一次性数据迁移脚本。
 *
 * 用法：
 *   DATABASE_URL=postgres://user:pass@host/db npx tsx scripts/migrate-to-pg.ts [sqlite-path]
 *
 * - sqlite-path 默认 DATA_DIR/server-ssl.db
 * - 先对 PG 执行迁移（创建表），再逐表批量导入数据。
 * - 布尔列自动从 0/1 转为 true/false。
 * - SERIAL 列在导入后重置 sequence。
 * - 结束时打印行数对比校验。
 */

import Database from "better-sqlite3";

// ---------------------------------------------------------------------------
// PG 连接
// ---------------------------------------------------------------------------
const pgUrl = process.env.DATABASE_URL;
if (!pgUrl) {
  console.error("❌ 需要设置 DATABASE_URL 环境变量");
  process.exit(1);
}

// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
const postgres = ((require("postgres") as any).default ?? require("postgres")) as typeof import("postgres");
const sql = postgres(pgUrl, { max: 4 });

// ---------------------------------------------------------------------------
// SQLite 源
// ---------------------------------------------------------------------------
const sqlitePath =
  process.argv[2] ??
  `${process.env.DATA_DIR ?? "data"}/server-ssl.db`;

let sqlite: Database.Database;
try {
  sqlite = new Database(sqlitePath, { readonly: true, fileMustExist: true });
} catch (err) {
  console.error(`❌ 无法打开 SQLite 数据库：${sqlitePath}`);
  console.error(err);
  process.exit(1);
}
sqlite.pragma("journal_mode = WAL");
console.log(`✅ 已打开 SQLite 数据库：${sqlitePath}`);

// ---------------------------------------------------------------------------
// 表定义：迁移顺序（外键依赖在前）
// ---------------------------------------------------------------------------

/**
 * 需要从 INTEGER 0/1 转换为 BOOLEAN 的列名集合（按表）。
 * 表名 → 列名数组。
 */
const BOOL_COLUMNS: Record<string, string[]> = {
  targets: [
    "alerts_enabled",
    "alert_down_enabled",
    "alert_ssl_enabled",
    "alert_gfw_enabled",
    "alert_escalation_enabled",
    "public_enabled",
    "enabled",
    "ssl_monitor",
  ],
  show_settings: ["enabled", "show_addresses", "show_latency"],
  show_targets: ["published", "show_address"],
  probe_results: ["ok"],
  ssl_checks: [
    "retrieved",
    "hostname_valid",
    "chain_trusted",
    "self_signed",
    "valid",
  ],
  alerts_log: ["ok"],
  security_audit_log: ["ok"],
};

/** 使用 SERIAL 的表+列 → 需要重置 sequence */
const SERIAL_COLUMNS: Record<string, string> = {
  tags: "id",
  targets: "id",
  probe_results: "id",
  ssl_checks: "id",
  incidents: "id",
  gfw_checks: "id",
  alerts_log: "id",
  notification_outbox: "id",
  security_audit_log: "id",
};

/**
 * 按外键依赖排序的迁移表顺序。
 * schema_migrations 单独处理（PG 迁移器自行管理）。
 */
const TABLES_IN_ORDER = [
  "tags",
  "targets",
  "target_tags",
  "show_targets",
  "probe_results",
  "ssl_checks",
  "incidents",
  "gfw_checks",
  "alerts_log",
  "notification_outbox",
  "service_heartbeats",
  "job_statuses",
  "security_audit_log",
  "show_settings",
].filter((table) => {
  if (table !== "show_settings" && table !== "show_targets") return true;
  return Boolean(sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
});

// ---------------------------------------------------------------------------
// 执行 PG 迁移（建表）
// ---------------------------------------------------------------------------
async function ensurePgSchema(): Promise<void> {
  console.log("\n📦 执行 PostgreSQL 迁移…");
  const { runPgMigrations } = await import("../src/lib/db/migrate-pg");
  await runPgMigrations(sql);
  console.log("✅ PostgreSQL schema 就绪");
}

// ---------------------------------------------------------------------------
// 数据迁移
// ---------------------------------------------------------------------------
const BATCH_SIZE = 500;

function convertRow(
  table: string,
  row: Record<string, unknown>,
): Record<string, unknown> {
  const boolCols = BOOL_COLUMNS[table];
  if (!boolCols) return row;
  const converted = { ...row };
  for (const col of boolCols) {
    if (col in converted && converted[col] !== null) {
      converted[col] = converted[col] === 1 || converted[col] === true;
    }
  }
  return converted;
}

async function migrateTable(table: string): Promise<number> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = sqlite.prepare(`SELECT * FROM ${table}`).all() as any[];
  if (rows.length === 0) {
    console.log(`  ⏭  ${table}: 空表，跳过`);
    return 0;
  }

  const columns = Object.keys(rows[0]);
  let imported = 0;

  for (let offset = 0; offset < rows.length; offset += BATCH_SIZE) {
    const batch = rows.slice(offset, offset + BATCH_SIZE);
    const converted = batch.map((row) => convertRow(table, row));

    // 构建批量 INSERT
    // 使用 sql.unsafe 和参数化值
    const colList = columns.map((c) => `"${c}"`).join(", ");
    const placeholders = converted.map(
      (_, rowIdx) =>
        `(${columns.map((_, colIdx) => `$${rowIdx * columns.length + colIdx + 1}`).join(", ")})`,
    ).join(", ");
    const values = converted.flatMap((row) =>
      columns.map((col) => row[col] ?? null),
    ) as (string | number | boolean | null)[];

    await sql.unsafe(
      `INSERT INTO ${table} (${colList}) VALUES ${placeholders} ON CONFLICT DO NOTHING`,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      values as any[],
    );
    imported += batch.length;
  }

  console.log(`  ✅ ${table}: ${imported} 行`);
  return imported;
}

async function resetSequences(): Promise<void> {
  console.log("\n🔄 重置 SERIAL 序列…");
  for (const [table, col] of Object.entries(SERIAL_COLUMNS)) {
    try {
      const seqName = `${table}_${col}_seq`;
      const [row] = await sql.unsafe(
        `SELECT COALESCE(MAX("${col}"), 0) + 1 AS next_val FROM ${table}`,
      );
      const nextVal = Number(row?.next_val ?? 1);
      await sql.unsafe(`SELECT setval('${seqName}', ${nextVal}, false)`);
    } catch {
      // 序列不存在说明该表无 SERIAL 列，跳过
    }
  }
  console.log("✅ 序列已重置");
}

async function verify(tables: string[]): Promise<boolean> {
  console.log("\n🔍 校验行数…");
  let allOk = true;
  for (const table of tables) {
    const sqliteCount = (
      sqlite.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as {
        c: number;
      }
    ).c;
    const [pgRow] = await sql.unsafe(
      `SELECT COUNT(*) AS c FROM ${table}`,
    );
    const pgCount = Number(pgRow?.c ?? 0);
    const match = sqliteCount === pgCount;
    if (!match) allOk = false;
    const icon = match ? "✅" : "❌";
    console.log(
      `  ${icon} ${table}: SQLite=${sqliteCount}, PG=${pgCount}${match ? "" : " ⚠️ 不匹配!"}`,
    );
  }
  return allOk;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main(): Promise<void> {
  console.log("═══════════════════════════════════════════════");
  console.log("  SQLite → PostgreSQL 数据迁移");
  console.log("═══════════════════════════════════════════════");

  await ensurePgSchema();
  // 合并到已有实例时，两库相同的目标 id 可能代表不同服务。
  const [existing] = await sql`SELECT EXISTS (SELECT 1 FROM targets) OR EXISTS (SELECT 1 FROM show_settings) AS populated`;
  const tables = existing.populated
    ? TABLES_IN_ORDER.filter((name) => name !== "show_targets" && name !== "show_settings")
    : TABLES_IN_ORDER;
  if (existing.populated) console.log("合并到已有实例，公开名单及发布开关沿用目标库设置。");

  console.log("\n📤 开始迁移数据…");
  // 禁用外键约束检查，导入完成后恢复
  await sql.unsafe("SET session_replication_role = 'replica'");

  try {
    for (const table of tables) {
      await migrateTable(table);
    }
  } finally {
    await sql.unsafe("SET session_replication_role = 'origin'");
  }

  await resetSequences();

  const ok = await verify(tables);

  sqlite.close();
  await sql.end();

  if (ok) {
    console.log("\n✅ 迁移完成，所有表行数一致！");
  } else {
    console.log("\n⚠️ 迁移完成，但部分表行数不一致，请检查。");
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("❌ 迁移失败:", err);
  process.exit(1);
});
