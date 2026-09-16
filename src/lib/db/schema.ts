/**
 * 数据库 Schema 统一导出。
 *
 * 始终导出 SQLite schema 定义作为类型源。
 * PostgreSQL schema (schema.pg.ts) 仅在 PG 模式的迁移和连接初始化中使用，
 * 不被业务代码直接导入。
 *
 * Drizzle 的查询 API 在两种驱动之间兼容，业务代码无需关心底层数据库类型。
 */
export * from "./schema.sqlite";
