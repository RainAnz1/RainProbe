import assert from "node:assert/strict";
import { test } from "node:test";

test("getDatabaseConfig: 默认返回 sqlite", () => {
  // 保存/还原环境变量
  const saved = process.env.DATABASE_TYPE;
  try {
    delete process.env.DATABASE_TYPE;
    // 必须重新 require 以使模块重新解析环境变量
    // 但 config.ts 是纯函数调用，可直接导入
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getDatabaseConfig } = require("@/lib/db/config");
    const config = getDatabaseConfig();
    assert.equal(config.type, "sqlite");
    assert.equal(config.postgresUrl, undefined);
  } finally {
    if (saved !== undefined) process.env.DATABASE_TYPE = saved;
    else delete process.env.DATABASE_TYPE;
  }
});

test("getDatabaseConfig: postgres 缺少 URL 时报错", () => {
  const savedType = process.env.DATABASE_TYPE;
  const savedUrl = process.env.DATABASE_URL;
  try {
    process.env.DATABASE_TYPE = "postgres";
    delete process.env.DATABASE_URL;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getDatabaseConfig } = require("@/lib/db/config");
    assert.throws(() => getDatabaseConfig(), /DATABASE_URL/);
  } finally {
    if (savedType !== undefined) process.env.DATABASE_TYPE = savedType;
    else delete process.env.DATABASE_TYPE;
    if (savedUrl !== undefined) process.env.DATABASE_URL = savedUrl;
    else delete process.env.DATABASE_URL;
  }
});

test("getDatabaseConfig: postgres URL 格式错误时报错", () => {
  const savedType = process.env.DATABASE_TYPE;
  const savedUrl = process.env.DATABASE_URL;
  try {
    process.env.DATABASE_TYPE = "postgres";
    process.env.DATABASE_URL = "mysql://localhost/db";
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getDatabaseConfig } = require("@/lib/db/config");
    assert.throws(() => getDatabaseConfig(), /格式错误/);
  } finally {
    if (savedType !== undefined) process.env.DATABASE_TYPE = savedType;
    else delete process.env.DATABASE_TYPE;
    if (savedUrl !== undefined) process.env.DATABASE_URL = savedUrl;
    else delete process.env.DATABASE_URL;
  }
});

test("getDatabaseConfig: 无效 DATABASE_TYPE 报错", () => {
  const savedType = process.env.DATABASE_TYPE;
  try {
    process.env.DATABASE_TYPE = "mysql";
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getDatabaseConfig } = require("@/lib/db/config");
    assert.throws(() => getDatabaseConfig(), /sqlite.*postgres/);
  } finally {
    if (savedType !== undefined) process.env.DATABASE_TYPE = savedType;
    else delete process.env.DATABASE_TYPE;
  }
});

test("getDatabaseConfig: postgres 正确解析连接参数", () => {
  const savedType = process.env.DATABASE_TYPE;
  const savedUrl = process.env.DATABASE_URL;
  const savedMax = process.env.POSTGRES_MAX_CONNECTIONS;
  const savedTimeout = process.env.POSTGRES_IDLE_TIMEOUT_MS;
  try {
    process.env.DATABASE_TYPE = "postgres";
    process.env.DATABASE_URL = "postgres://user:pass@localhost:5432/testdb";
    process.env.POSTGRES_MAX_CONNECTIONS = "10";
    process.env.POSTGRES_IDLE_TIMEOUT_MS = "15000";
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getDatabaseConfig } = require("@/lib/db/config");
    const config = getDatabaseConfig();
    assert.equal(config.type, "postgres");
    assert.equal(config.postgresUrl, "postgres://user:pass@localhost:5432/testdb");
    assert.equal(config.postgresMaxConnections, 10);
    assert.equal(config.postgresIdleTimeoutMs, 15000);
  } finally {
    if (savedType !== undefined) process.env.DATABASE_TYPE = savedType;
    else delete process.env.DATABASE_TYPE;
    if (savedUrl !== undefined) process.env.DATABASE_URL = savedUrl;
    else delete process.env.DATABASE_URL;
    if (savedMax !== undefined) process.env.POSTGRES_MAX_CONNECTIONS = savedMax;
    else delete process.env.POSTGRES_MAX_CONNECTIONS;
    if (savedTimeout !== undefined) process.env.POSTGRES_IDLE_TIMEOUT_MS = savedTimeout;
    else delete process.env.POSTGRES_IDLE_TIMEOUT_MS;
  }
});

test("双 Schema 导出字段一致", async () => {
  const sqlite = await import("@/lib/db/schema.sqlite");
  const pg = await import("@/lib/db/schema.pg");

  // 两套 schema 应该导出相同的表名集合
  const sqliteExports = new Set(Object.keys(sqlite));
  const pgExports = new Set(Object.keys(pg));

  for (const key of sqliteExports) {
    assert.ok(pgExports.has(key), `PG schema 缺少导出：${key}`);
  }
  for (const key of pgExports) {
    assert.ok(sqliteExports.has(key), `SQLite schema 多余导出：${key}`);
  }
});

test("检查版本列在 SQLite 和 PostgreSQL 中均为非空且默认值为 0", async () => {
  const sqlite = await import("@/lib/db/schema.sqlite");
  const pg = await import("@/lib/db/schema.pg");
  for (const schema of [sqlite, pg]) {
    for (const column of [
      schema.targets.settingsRevision, schema.targets.probeRevision, schema.targets.sslRevision, schema.targets.gfwRevision,
      schema.probeResults.revision, schema.sslChecks.revision, schema.gfwChecks.revision,
    ]) {
      assert.equal(column.notNull, true);
      assert.equal(column.default, 0);
    }
  }
});

test("PG 迁移版本号与 SQLite 一致", async () => {
  const { CURRENT_SCHEMA_VERSION } = await import("@/lib/db/migrate");
  const { PG_CURRENT_SCHEMA_VERSION } = await import("@/lib/db/migrate-pg");
  assert.equal(
    PG_CURRENT_SCHEMA_VERSION,
    CURRENT_SCHEMA_VERSION,
    `PG 版本 ${PG_CURRENT_SCHEMA_VERSION} 与 SQLite 版本 ${CURRENT_SCHEMA_VERSION} 不一致`,
  );
});

test("PG 维护窗口和证书日期支持 2038 年以后的时间并返回数值", async () => {
  const { targets, sslChecks } = await import("@/lib/db/schema.pg");
  for (const column of [targets.maintenanceUntil, sslChecks.notBefore, sslChecks.notAfter]) {
    assert.equal(column.getSQLType(), "bigint");
    assert.equal(column.mapFromDriverValue("4102444800"), 4_102_444_800);
  }
});

test("PG 从 v19 升级时扩展证书日期并补齐主标签关联", async () => {
  const { runPgMigrations } = await import("@/lib/db/migrate-pg");
  const sql: string[] = [];
  const tx = {
    unsafe(query: string) {
      if (query.includes("SELECT version FROM schema_migrations")) {
        return [15, 16, 17, 18, 19].map((version) => ({ version }));
      }
      sql.push(query);
    },
  };
  await runPgMigrations({ begin: (run: (client: typeof tx) => Promise<void>) => run(tx) });
  const changes = sql.join("\n");
  assert.match(changes, /ALTER TABLE ssl_checks\s+ALTER COLUMN not_before TYPE BIGINT,\s+ALTER COLUMN not_after TYPE BIGINT/i);
  assert.match(changes, /INSERT INTO target_tags.*JOIN tags.*WHERE NOT EXISTS/is);
});
