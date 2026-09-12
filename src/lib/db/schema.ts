import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** 监控目标 */
export const targets = sqliteTable("targets", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  host: text("host").notNull(),
  port: integer("port").notNull().default(443),
  /** domain | ip（由 host 自动识别） */
  kind: text("kind", { enum: ["domain", "ip"] }).notNull().default("domain"),
  groupName: text("group_name").notNull().default(""),
  /** tcp | icmp | http */
  checkMethod: text("check_method", { enum: ["tcp", "icmp", "http"] })
    .notNull()
    .default("tcp"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  sslMonitor: integer("ssl_monitor", { mode: "boolean" }).notNull().default(true),
  createdAt: integer("created_at").notNull(),
});

/** 定时延迟探测结果（默认每 5 分钟） */
export const probeResults = sqliteTable(
  "probe_results",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    targetId: integer("target_id")
      .notNull()
      .references(() => targets.id, { onDelete: "cascade" }),
    /** Unix 秒 */
    ts: integer("ts").notNull(),
    method: text("method").notNull(),
    ok: integer("ok", { mode: "boolean" }).notNull(),
    latencyMs: integer("latency_ms"),
    error: text("error"),
  },
  (t) => [index("idx_probe_target_ts").on(t.targetId, t.ts)],
);

/** SSL 证书检查快照（每日） */
export const sslChecks = sqliteTable(
  "ssl_checks",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    targetId: integer("target_id")
      .notNull()
      .references(() => targets.id, { onDelete: "cascade" }),
    ts: integer("ts").notNull(),
    issuer: text("issuer"),
    subject: text("subject"),
    notBefore: integer("not_before"),
    notAfter: integer("not_after"),
    daysLeft: integer("days_left"),
    valid: integer("valid", { mode: "boolean" }).notNull(),
    error: text("error"),
  },
  (t) => [index("idx_ssl_target_ts").on(t.targetId, t.ts)],
);

/** 事件：宕机（down）/ 证书（ssl）/ 被墙（gfw） */
export const incidents = sqliteTable(
  "incidents",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    targetId: integer("target_id")
      .notNull()
      .references(() => targets.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    summary: text("summary").notNull(),
    startedAt: integer("started_at").notNull(),
    resolvedAt: integer("resolved_at"),
  },
  (t) => [index("idx_incidents_target_started").on(t.targetId, t.startedAt)],
);

/** 被墙（GFW）启发式检测结果 */
export const gfwChecks = sqliteTable(
  "gfw_checks",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    targetId: integer("target_id")
      .notNull()
      .references(() => targets.id, { onDelete: "cascade" }),
    ts: integer("ts").notNull(),
    /** ok | server_down | suspected_blocked | unknown */
    verdict: text("verdict").notNull(),
    evidence: text("evidence"),
  },
  (t) => [index("idx_gfw_target_ts").on(t.targetId, t.ts)],
);

/** 三网/第三方节点延迟记录（实验性，数据来自第三方公共接口） */
export const routeChecks = sqliteTable(
  "route_checks",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    targetId: integer("target_id")
      .notNull()
      .references(() => targets.id, { onDelete: "cascade" }),
    ts: integer("ts").notNull(),
    isp: text("isp").notNull(),
    node: text("node").notNull().default(""),
    /** ping | traceroute */
    method: text("method").notNull().default("ping"),
    ok: integer("ok", { mode: "boolean" }).notNull(),
    avgLatencyMs: integer("avg_latency_ms"),
    resultJson: text("result_json"),
  },
  (t) => [index("idx_route_target_ts").on(t.targetId, t.ts)],
);

/** 告警发送日志（用于去重，防止重复通知） */
export const alertsLog = sqliteTable(
  "alerts_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    dedupKey: text("dedup_key").notNull(),
    channel: text("channel").notNull(),
    ok: integer("ok", { mode: "boolean" }).notNull(),
    error: text("error"),
    ts: integer("ts").notNull(),
  },
  (t) => [index("idx_alerts_dedup_ts").on(t.dedupKey, t.ts)],
);

/** 小时级聚合（原始数据 30 天，聚合保留 1 年） */
export const aggregatesHourly = sqliteTable(
  "aggregates_hourly",
  {
    targetId: integer("target_id")
      .notNull()
      .references(() => targets.id, { onDelete: "cascade" }),
    hourTs: integer("hour_ts").notNull(),
    okCount: integer("ok_count").notNull(),
    failCount: integer("fail_count").notNull(),
    avgLatencyMs: integer("avg_latency_ms"),
  },
  (t) => [primaryKey({ columns: [t.targetId, t.hourTs] })],
);
