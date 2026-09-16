import { getDatabasePath } from "./paths";

export type DatabaseType = "sqlite" | "postgres";

export interface DatabaseConfig {
  type: DatabaseType;
  sqlitePath?: string;
  postgresUrl?: string;
  postgresMaxConnections?: number;
  postgresIdleTimeoutMs?: number;
}

export function getDatabaseConfig(): DatabaseConfig {
  const type = (process.env.DATABASE_TYPE ?? "sqlite") as DatabaseType;

  if (type !== "sqlite" && type !== "postgres") {
    throw new Error(
      `DATABASE_TYPE 必须是 "sqlite" 或 "postgres"，当前值：${type}`,
    );
  }

  if (type === "postgres") {
    const url = process.env.DATABASE_URL;
    if (!url) {
      throw new Error("DATABASE_TYPE=postgres 时必须设置 DATABASE_URL");
    }
    if (!url.startsWith("postgres://") && !url.startsWith("postgresql://")) {
      throw new Error(
        "DATABASE_URL 格式错误，必须以 postgres:// 或 postgresql:// 开头",
      );
    }

    const maxConnections = process.env.POSTGRES_MAX_CONNECTIONS
      ? Number.parseInt(process.env.POSTGRES_MAX_CONNECTIONS, 10)
      : 20;
    const idleTimeoutMs = process.env.POSTGRES_IDLE_TIMEOUT_MS
      ? Number.parseInt(process.env.POSTGRES_IDLE_TIMEOUT_MS, 10)
      : 30000;

    if (Number.isNaN(maxConnections) || maxConnections <= 0) {
      throw new Error("POSTGRES_MAX_CONNECTIONS 必须是正整数");
    }
    if (Number.isNaN(idleTimeoutMs) || idleTimeoutMs <= 0) {
      throw new Error("POSTGRES_IDLE_TIMEOUT_MS 必须是正整数");
    }

    return {
      type,
      postgresUrl: url,
      postgresMaxConnections: maxConnections,
      postgresIdleTimeoutMs: idleTimeoutMs,
    };
  }

  return {
    type: "sqlite",
    sqlitePath: getDatabasePath(),
  };
}
