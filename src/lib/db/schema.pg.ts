import { bigint, boolean, index, integer, pgTable, primaryKey, serial, text } from "drizzle-orm/pg-core";

/** 可复用的目标标签。 */
export const tags = pgTable("tags", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  createdAt: integer("created_at").notNull(),
});

/** 目标与标签的多对多关联。 */
export const targetTags = pgTable("target_tags", {
  targetId: integer("target_id")
    .notNull()
    .references(() => targets.id, { onDelete: "cascade" }),
  tagId: integer("tag_id")
    .notNull()
    .references(() => tags.id, { onDelete: "cascade" }),
}, (t) => [
  primaryKey({ columns: [t.targetId, t.tagId] }),
  index("idx_target_tags_tag").on(t.tagId),
]);

/** 监控目标 */
export const targets = pgTable("targets", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  host: text("host").notNull(),
  port: integer("port").notNull().default(443),
  /** domain | ip（由 host 自动识别） */
  kind: text("kind").notNull().default("domain"),
  groupName: text("group_name").notNull().default(""),
  tagId: integer("tag_id").references(() => tags.id, { onDelete: "set null" }),
  /** tcp | icmp | http */
  checkMethod: text("check_method").notNull().default("tcp"),
  /** auto | http | https；仅 HTTP 探测使用 */
  httpScheme: text("http_scheme").notNull().default("auto"),
  httpPath: text("http_path").notNull().default("/"),
  httpMethod: text("http_method").notNull().default("GET"),
  httpHostHeader: text("http_host_header").notNull().default(""),
  expectedStatusMin: integer("expected_status_min").notNull().default(200),
  expectedStatusMax: integer("expected_status_max").notNull().default(399),
  timeoutMs: integer("timeout_ms").notNull().default(3000),
  retries: integer("retries").notNull().default(0),
  recoveryThreshold: integer("recovery_threshold").notNull().default(1),
  /** 编辑版本与采样版本独立，修改告警策略或标签也能避免被旧表单覆盖。 */
  settingsRevision: integer("settings_revision").notNull().default(0),
  /** 三类检查独立记录配置版本，变更后仅使用对应版本的样本判定当前状态。 */
  probeRevision: integer("probe_revision").notNull().default(0),
  sslRevision: integer("ssl_revision").notNull().default(0),
  gfwRevision: integer("gfw_revision").notNull().default(0),
  alertsEnabled: boolean("alerts_enabled").notNull().default(true),
  alertDownEnabled: boolean("alert_down_enabled").notNull().default(true),
  alertSslEnabled: boolean("alert_ssl_enabled").notNull().default(true),
  alertGfwEnabled: boolean("alert_gfw_enabled").notNull().default(true),
  /** 每日静默起止分钟（0-1439）；两个字段必须同时为空或同时有值。 */
  quietStartMin: integer("quiet_start_min"),
  quietEndMin: integer("quiet_end_min"),
  /** 一次性维护窗口结束时间（Unix 秒）；窗口内继续探测和记录事件，但不发送目标告警。 */
  maintenanceUntil: bigint("maintenance_until", { mode: "number" }),
  /** 持续故障升级通知开关。 */
  alertEscalationEnabled: boolean("alert_escalation_enabled").notNull().default(true),
  /** 升级阶梯：逗号分隔的分钟数（如 `30,120,360`）；为空表示使用全局 ALERT_ESCALATION_STEPS。 */
  alertEscalationSteps: text("alert_escalation_steps"),
  enabled: boolean("enabled").notNull().default(true),
  sslMonitor: boolean("ssl_monitor").notNull().default(true),
  createdAt: integer("created_at").notNull(),
});

/** 定时延迟探测结果 */
export const probeResults = pgTable(
  "probe_results",
  {
    id: serial("id").primaryKey(),
    targetId: integer("target_id")
      .notNull()
      .references(() => targets.id, { onDelete: "cascade" }),
    /** Unix 秒 */
    ts: integer("ts").notNull(),
    revision: integer("revision").notNull().default(0),
    method: text("method").notNull(),
    ok: boolean("ok").notNull(),
    latencyMs: integer("latency_ms"),
    retryCount: integer("retry_count").notNull().default(0),
    error: text("error"),
    errorKind: text("error_kind"),
    nodeId: text("node_id").notNull().default("__local__"),
  },
  (t) => [
    index("idx_probe_target_ts").on(t.targetId, t.ts),
    index("idx_probe_target_node_ts").on(t.targetId, t.nodeId, t.ts),
  ],
);

/** SSL 证书检查快照（每日） */
export const sslChecks = pgTable(
  "ssl_checks",
  {
    id: serial("id").primaryKey(),
    targetId: integer("target_id")
      .notNull()
      .references(() => targets.id, { onDelete: "cascade" }),
    ts: integer("ts").notNull(),
    revision: integer("revision").notNull().default(0),
    issuer: text("issuer"),
    subject: text("subject"),
    notBefore: bigint("not_before", { mode: "number" }),
    notAfter: bigint("not_after", { mode: "number" }),
    daysLeft: integer("days_left"),
    retrieved: boolean("retrieved").notNull().default(false),
    status: text("status").notNull().default("unknown"),
    hostnameValid: boolean("hostname_valid"),
    chainTrusted: boolean("chain_trusted"),
    selfSigned: boolean("self_signed"),
    sanJson: text("san_json"),
    fingerprint256: text("fingerprint_256"),
    chainJson: text("chain_json"),
    authorizationError: text("authorization_error"),
    valid: boolean("valid").notNull(),
    error: text("error"),
  },
  (t) => [index("idx_ssl_target_ts").on(t.targetId, t.ts)],
);

/** 事件：宕机（down）/ 证书（ssl）/ 被墙（gfw） */
export const incidents = pgTable(
  "incidents",
  {
    id: serial("id").primaryKey(),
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
export const gfwChecks = pgTable(
  "gfw_checks",
  {
    id: serial("id").primaryKey(),
    targetId: integer("target_id")
      .notNull()
      .references(() => targets.id, { onDelete: "cascade" }),
    ts: integer("ts").notNull(),
    revision: integer("revision").notNull().default(0),
    /** ok | server_down | suspected_blocked | unknown */
    verdict: text("verdict").notNull(),
    evidence: text("evidence"),
    nodeId: text("node_id").notNull().default("__local__"),
  },
  (t) => [
    index("idx_gfw_target_ts").on(t.targetId, t.ts),
    index("idx_gfw_target_node_ts").on(t.targetId, t.nodeId, t.ts),
  ],
);

/** 告警发送日志（用于去重，防止重复通知） */
export const alertsLog = pgTable(
  "alerts_log",
  {
    id: serial("id").primaryKey(),
    title: text("title"),
    dedupKey: text("dedup_key").notNull(),
    channel: text("channel").notNull(),
    ok: boolean("ok").notNull(),
    error: text("error"),
    attempt: integer("attempt").notNull().default(1),
    /** 失败后的最早重试时间；成功记录为空。 */
    nextRetryAt: integer("next_retry_at"),
    ts: integer("ts").notNull(),
  },
  (t) => [
    index("idx_alerts_dedup_ts").on(t.dedupKey, t.ts),
    index("idx_alerts_channel_dedup_ts").on(t.channel, t.dedupKey, t.ts),
  ],
);

/**
 * 对外通知事件流。每条告警在进入渠道发送前先落一行，外部机器人可以按 `id` 游标增量拉取。
 * 与 `alerts_log` 的区别：`alerts_log` 记录「某渠道发送成功与否」，本表记录「发生了什么事」，
 * 因此即使一个推送渠道都没配置，拉取方依旧能拿到完整事件。
 */
export const notificationOutbox = pgTable(
  "notification_outbox",
  {
    /** 自增主键，同时作为外部消费方的拉取游标。 */
    id: serial("id").primaryKey(),
    /** 与告警去重键一致。注意它带有效窗口，不是永久唯一 id：
     *  SSL 告警窗口 10 天，同一个键会在 10 天后合法复现。详见 docs/integrations.md。 */
    dedupKey: text("dedup_key").notNull(),
    ts: integer("ts").notNull(),
    /** down | ssl | gfw | host | test */
    kind: text("kind").notNull(),
    /** open | resolved | escalate | test */
    action: text("action").notNull(),
    /** 升级等级，非升级通知为空。 */
    level: integer("level"),
    /** critical | warning | info | recovery */
    severity: text("severity").notNull(),
    targetId: integer("target_id"),
    incidentId: integer("incident_id"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    /** 推送给机器人的完整 JSON，拉取时原样返回，保证两种投递方式契约一致。 */
    payload: text("payload").notNull(),
  },
  (t) => [
    index("idx_outbox_ts").on(t.ts),
    index("idx_outbox_dedup_ts").on(t.dedupKey, t.ts),
  ],
);

/** Web/worker 等后台服务的最后存活时间，用于部署健康检查。 */
export const serviceHeartbeats = pgTable("service_heartbeats", {
  service: text("service").primaryKey(),
  /** Unix 秒 */
  ts: integer("ts").notNull(),
  details: text("details"),
});

/** worker 调度任务的最近运行结果，用于识别持续失败和调度停滞。 */
export const jobStatuses = pgTable("job_statuses", {
  name: text("name").primaryKey(),
  lastStartedAt: integer("last_started_at"),
  lastSuccessAt: integer("last_success_at"),
  lastFailureAt: integer("last_failure_at"),
  lastDurationMs: integer("last_duration_ms"),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  lastError: text("last_error"),
});

/** 管理登录和越权访问审计；不得记录令牌、Cookie 或请求体。 */
export const securityAuditLog = pgTable(
  "security_audit_log",
  {
    id: serial("id").primaryKey(),
    ts: integer("ts").notNull(),
    eventType: text("event_type").notNull(),
    ok: boolean("ok").notNull(),
    clientIp: text("client_ip").notNull(),
    userAgent: text("user_agent"),
    path: text("path"),
    details: text("details"),
  },
  (t) => [
    index("idx_security_audit_ts").on(t.ts),
    index("idx_security_audit_event_ip_ts").on(t.eventType, t.clientIp, t.ts),
  ],
);


export const showSettings = pgTable("show_settings", {
  id: integer("id").primaryKey(),
  enabled: boolean("enabled").notNull().default(false),
  showAddresses: boolean("show_addresses").notNull().default(false),
  showLatency: boolean("show_latency").notNull().default(true),
  groupsJson: text("groups_json").notNull().default("[]"),
});

export const showTargets = pgTable("show_targets", {
  targetId: integer("target_id").primaryKey().references(() => targets.id, { onDelete: "cascade" }),
  alias: text("alias").notNull(),
  published: boolean("published").notNull().default(true),
  showAddress: boolean("show_address").notNull().default(false),
  groupId: text("group_id"),
});
