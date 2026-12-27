import type Database from "better-sqlite3";
import type postgres from "postgres";
import { CURRENT_SCHEMA_VERSION, MISSING_PRIMARY_TAGS_SQL } from "../src/lib/db/migrate";

// 父表先写，迁移期间保留 PostgreSQL 外键及唯一约束。
const TABLES = [
  "tags", "targets", "target_tags", "show_targets", "probe_results", "ssl_checks", "incidents",
  "gfw_checks", "alerts_log", "notification_outbox", "service_heartbeats", "job_statuses",
  "security_audit_log", "show_settings",
] as const;
type Table = (typeof TABLES)[number];
const PUBLIC = new Set<Table>(["show_targets", "show_settings"]);
const INSTANCE_STATE = new Set<Table>([...PUBLIC, "service_heartbeats", "job_statuses"]);
const SERIAL = new Set<Table>([
  "tags", "targets", "probe_results", "ssl_checks", "incidents", "gfw_checks",
  "alerts_log", "notification_outbox", "security_audit_log",
]);
const BOOLEAN_COLUMNS: Partial<Record<Table, string[]>> = {
  targets: [
    "alerts_enabled", "alert_down_enabled", "alert_ssl_enabled", "alert_gfw_enabled",
    "alert_escalation_enabled", "public_enabled", "enabled", "ssl_monitor",
  ],
  show_settings: ["enabled", "show_addresses", "show_latency"],
  show_targets: ["published", "show_address"],
  probe_results: ["ok"],
  ssl_checks: ["retrieved", "hostname_valid", "chain_trusted", "self_signed", "valid"],
  alerts_log: ["ok"],
  security_audit_log: ["ok"],
};

/** 在连接目标数据库前检查源库；旧版没有独立公开页表。 */
export function sourceTables(source: Database.Database): Table[] {
  const names = new Set(source.prepare<[], { name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table'",
  ).all().map(({ name }) => name));
  if (names.has("schema_migrations")) {
    const row = source.prepare<[], { version: number | null }>(
      "SELECT max(version) AS version FROM schema_migrations",
    ).get();
    if (row?.version && row.version > CURRENT_SCHEMA_VERSION) {
      throw new Error(`源库版本 ${row.version} 高于当前支持的 ${CURRENT_SCHEMA_VERSION}，请使用匹配版本的迁移工具`);
    }
  }
  const missing = TABLES.filter((table) => !PUBLIC.has(table) && !names.has(table));
  if (missing.length) {
    throw new Error(`源库缺少核心表 ${missing.join(", ")}，请核对文件或先升级 SQLite 副本`);
  }
  return TABLES.filter((table) => names.has(table));
}

type Row = Record<string, string | number | boolean | null>;

export function* batches(source: Database.Database, table: Table) {
  const columns = BOOLEAN_COLUMNS[table] ?? [];
  // 只读源库可能还没执行 v20。仅从源库自己的有效主标签补关联，参与同一批次和行数核对。
  const query = table === "target_tags"
    ? `SELECT target_id, tag_id FROM target_tags UNION ALL ${MISSING_PRIMARY_TAGS_SQL}`
    : `SELECT * FROM ${table}`;
  let batch: Row[] = [];
  for (const row of source.prepare<[], Row>(query).iterate()) {
    for (const col of columns) {
      if (row[col] != null) row[col] = row[col] === 1 || row[col] === true;
    }
    batch.push(row);
    if (batch.length === 500) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length) yield batch;
}

async function countRows(tx: postgres.TransactionSql, table: Table) {
  const [row] = await tx`SELECT count(*) AS total FROM ${tx(table)}`;
  return Number(row.total);
}

/** 在写入前分别核对两端的历史编号。通知没有外键，目标删除后仍会留下引用。 */
async function planSequences(source: Database.Database, tx: postgres.TransactionSql, tables: Table[]) {
  const refs = source.prepare<[], Record<string, number | null>>(`
    SELECT min(target_id) AS first_target, max(target_id) AS last_target,
           min(incident_id) AS first_incident, max(incident_id) AS last_incident
    FROM notification_outbox
  `).get()!;
  const sourceRefs: Partial<Record<Table, { first: number | null; last: number | null }>> = {
    targets: { first: refs.first_target, last: refs.last_target },
    incidents: { first: refs.first_incident, last: refs.last_incident },
  };
  const [pgRefs] = await tx`
    SELECT max(target_id) AS targets, max(incident_id) AS incidents FROM notification_outbox
  `;
  const sourceSequence = source.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'").get()
    ? source.prepare<[string], { seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = ?")
    : undefined;
  const restarts: { sequence: string; next: number }[] = [];
  let hasHistory = false;
  for (const table of tables) {
    if (!SERIAL.has(table)) continue;
    const sequence = `${table}_id_seq`;
    const [row] = await tx`
      SELECT (SELECT max(id) FROM ${tx(table)}) AS highest, last_value, is_called FROM ${tx(sequence)}
    `;
    // 新序列和 RESTART 之后的 last_value 尚未分配。
    const issued = Number(row.last_value) - (row.is_called ? 0 : 1);
    const reserved = Math.max(issued, Number(row.highest ?? 0), Number(pgRefs[table] ?? 0));
    if (reserved > 0) hasHistory = true;

    const ids = source.prepare<[], { first_id: number | null; last_id: number | null }>(`
      SELECT (SELECT min(id) FROM ${table}) AS first_id, (SELECT max(id) FROM ${table}) AS last_id
    `).get()!;
    const ref = sourceRefs[table];
    if (ref || table === "notification_outbox") {
      const first = Math.min(ids.first_id ?? Infinity, ref?.first ?? Infinity);
      if (first <= reserved) {
        const reason = table === "notification_outbox" ? "可能被已有拉取游标跳过" : "可能关联已删除对象或历史通知";
        throw new Error(`${table} 编号 ${first} 未超出目标库已用范围（至 ${reserved}），${reason}，请迁移到空库`);
      }
    }
    const highest = Math.max(reserved, ids.last_id ?? 0, ref?.last ?? 0, sourceSequence?.get(table)?.seq ?? 0);
    if (!Number.isSafeInteger(highest) || highest >= 2_147_483_647) {
      throw new Error(`${table} 无法分配下一个 PostgreSQL SERIAL 编号，请检查源库和目标库的序列`);
    }
    if (highest > issued) restarts.push({ sequence, next: highest + 1 });
  }
  return { hasHistory, restarts };
}

export async function copyData(source: Database.Database, tx: postgres.TransactionSql, tables: Table[]) {
  // 固定核对基线，防止并发写入影响行数或在导入期间改变目标库的公开设置。
  await tx.unsafe(`LOCK TABLE ${TABLES.join(", ")} IN SHARE ROW EXCLUSIVE MODE`);
  const before = new Map<Table, number>();
  for (const table of TABLES) before.set(table, await countRows(tx, table));
  const { hasHistory, restarts } = await planSequences(source, tx, tables);
  const merging = hasHistory || [...before.values()].some((count) => count > 0);
  if (merging) {
    console.log("目标库已有数据或编号分配记录，沿用其公开设置、公开名单、心跳和任务状态。");
    // 源库的孤立样本不能借用目标库中恰好同号的目标通过外键检查。
    for (const table of tables) {
      if (INSTANCE_STATE.has(table)) continue;
      if (source.prepare(`PRAGMA foreign_key_check(${table})`).get()) {
        throw new Error(`源库 ${table} 存在无效外键，已停止合并`);
      }
    }
  }

  const report: { table: Table; added: number }[] = [];
  for (const table of tables) {
    if (merging && INSTANCE_STATE.has(table)) continue;
    let added = 0;
    try {
      for (const batch of batches(source, table)) {
        // 使用源库的实际列名。旧库没有的版本列由目标库的默认值补齐。
        await tx`INSERT INTO ${tx(table)} ${tx(batch)}`;
        added += batch.length;
      }
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        throw new Error(`${table} 存在主键或唯一值冲突，已取消本次数据导入，请使用空库或核对冲突记录`);
      }
      throw error;
    }
    const delta = await countRows(tx, table) - before.get(table)!;
    if (delta !== added) throw new Error(`${table} 行数不符，源库 ${added} 行，目标库新增 ${delta} 行`);
    report.push({ table, added });
  }
  // ALTER SEQUENCE RESTART 可随事务回滚。即使历史已清空，也保留曾经分配的编号。
  for (const { sequence, next } of restarts) {
    await tx.unsafe(`ALTER SEQUENCE ${sequence} RESTART WITH ${next}`);
  }
  return report;
}
