import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/** 可复用的目标标签（当前每个目标选择一个标签）。 */
export const tags = sqliteTable("tags", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull().unique(),
  createdAt: integer("created_at").notNull(),
});

/** 监控目标 */
export const targets = sqliteTable("targets", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  host: text("host").notNull(),
  port: integer("port").notNull().default(443),
  /** domain | ip（由 host 自动识别） */
  kind: text("kind", { enum: ["domain", "ip"] }).notNull().default("domain"),
  groupName: text("group_name").notNull().default(""),
  tagId: integer("tag_id").references(() => tags.id, { onDelete: "set null" }),
  /** tcp | icmp | http */
  checkMethod: text("check_method", { enum: ["tcp", "icmp", "http"] })
    .notNull()
    .default("tcp"),
  /** auto | http | https；仅 HTTP 探测使用 */
  httpScheme: text("http_scheme", { enum: ["auto", "http", "https"] })
    .notNull()
    .default("auto"),
  httpPath: text("http_path").notNull().default("/"),
  httpMethod: text("http_method", { enum: ["GET", "HEAD"] }).notNull().default("GET"),
  httpHostHeader: text("http_host_header").notNull().default(""),
  expectedStatusMin: integer("expected_status_min").notNull().default(200),
  expectedStatusMax: integer("expected_status_max").notNull().default(399),
  timeoutMs: integer("timeout_ms").notNull().default(3000),
  retries: integer("retries").notNull().default(0),
  recoveryThreshold: integer("recovery_threshold").notNull().default(1),
  alertsEnabled: integer("alerts_enabled", { mode: "boolean" }).notNull().default(true),
  alertDownEnabled: integer("alert_down_enabled", { mode: "boolean" }).notNull().default(true),
  alertSslEnabled: integer("alert_ssl_enabled", { mode: "boolean" }).notNull().default(true),
  alertGfwEnabled: integer("alert_gfw_enabled", { mode: "boolean" }).notNull().default(true),
  /** 每日静默起止分钟（0-1439）；两个字段必须同时为空或同时有值。 */
  quietStartMin: integer("quiet_start_min"),
  quietEndMin: integer("quiet_end_min"),
  /** 一次性维护窗口结束时间（Unix 秒）；窗口内继续探测和记录事件，但不发送目标告警。 */
  maintenanceUntil: integer("maintenance_until"),
  /** 持续故障升级通知开关。 */
  alertEscalationEnabled: integer("alert_escalation_enabled", { mode: "boolean" })
    .notNull()
    .default(true),
  /** 升级阶梯：逗号分隔的分钟数（如 `30,120,360`）；为空表示使用全局 ALERT_ESCALATION_STEPS。 */
  alertEscalationSteps: text("alert_escalation_steps"),
  /** 是否在对外公开状态页展示；默认关闭，必须逐个显式公开。 */
  publicEnabled: integer("public_enabled", { mode: "boolean" }).notNull().default(false),
  /** 公开状态页上的对外名称；为空时回退到 `name`。用于隐藏内部命名。 */
  publicName: text("public_name").notNull().default(""),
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
    errorKind: text("error_kind", {
      enum: ["dns", "timeout", "connection_refused", "tls", "http_status", "network", "unknown"],
    }),
    nodeId: text("node_id").notNull().default("__local__"),
  },
  (t) => [
    index("idx_probe_target_ts").on(t.targetId, t.ts),
    index("idx_probe_target_node_ts").on(t.targetId, t.nodeId, t.ts),
  ],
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
    retrieved: integer("retrieved", { mode: "boolean" }).notNull().default(false),
    status: text("status", {
      enum: [
        "valid",
        "expired",
        "not_yet_valid",
        "hostname_mismatch",
        "self_signed",
        "untrusted_chain",
        "connection_error",
        "unknown",
      ],
    })
      .notNull()
      .default("unknown"),
    hostnameValid: integer("hostname_valid", { mode: "boolean" }),
    chainTrusted: integer("chain_trusted", { mode: "boolean" }),
    selfSigned: integer("self_signed", { mode: "boolean" }),
    sanJson: text("san_json"),
    fingerprint256: text("fingerprint_256"),
    chainJson: text("chain_json"),
    authorizationError: text("authorization_error"),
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
    /** ok | server_down | suspected_blocked | confirmed_blocked | unknown */
    verdict: text("verdict").notNull(),
    evidence: text("evidence"),
    nodeId: text("node_id").notNull().default("__local__"),
  },
  (t) => [
    index("idx_gfw_target_ts").on(t.targetId, t.ts),
    index("idx_gfw_target_node_ts").on(t.targetId, t.nodeId, t.ts),
  ],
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
export const notificationOutbox = sqliteTable(
  "notification_outbox",
  {
    /** 自增主键，同时作为外部消费方的拉取游标。 */
    id: integer("id").primaryKey({ autoIncrement: true }),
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
export const serviceHeartbeats = sqliteTable("service_heartbeats", {
  service: text("service").primaryKey(),
  /** Unix 秒 */
  ts: integer("ts").notNull(),
  details: text("details"),
});

/** worker 调度任务的最近运行结果，用于识别持续失败和调度停滞。 */
export const jobStatuses = sqliteTable("job_statuses", {
  name: text("name").primaryKey(),
  lastStartedAt: integer("last_started_at"),
  lastSuccessAt: integer("last_success_at"),
  lastFailureAt: integer("last_failure_at"),
  lastDurationMs: integer("last_duration_ms"),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  lastError: text("last_error"),
});

/**
 * 对外公开状态页的维护公告与事件说明。
 *
 * 内容由管理员手写，会原样展示给公开访问者，不要写入主机名、内网地址或凭据。
 */
export const announcements = sqliteTable(
  "announcements",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    /** info | maintenance | incident */
    severity: text("severity", { enum: ["info", "maintenance", "incident"] })
      .notNull()
      .default("info"),
    /** 生效时间（Unix 秒）；早于该时间不展示。 */
    startsAt: integer("starts_at").notNull(),
    /** 结束时间（Unix 秒）；为空表示长期有效，直到手动下线。 */
    endsAt: integer("ends_at"),
    /** 草稿开关：为 false 时任何时间都不对外展示。 */
    published: integer("published", { mode: "boolean" }).notNull().default(true),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("idx_announcements_starts").on(t.startsAt)],
);

/** 探测节点注册表。内置 worker 为 `__local__`，远程 Agent 通过 API 注册。 */
export const probeNodes = sqliteTable("probe_nodes", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** cn | overseas | 空（管理员在注册时指定） */
  region: text("region").notNull().default(""),
  isp: text("isp").notNull().default(""),
  tokenHash: text("token_hash").notNull(),
  isBuiltin: integer("is_builtin", { mode: "boolean" }).notNull().default(false),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  lastSeenAt: integer("last_seen_at"),
  registeredAt: integer("registered_at").notNull(),
  ipAddress: text("ip_address").notNull().default(""),
  version: text("version").notNull().default(""),
});

/**
 * 主机资源指标时间序列。
 *
 * 所有数值列都可空：CPU 使用率和网速是两次采样的增量，首次采样、计数器回绕和
 * 长时间挂起都必须留 `null`。写 `0` 会让「没有数据」在图上长得和「机器很闲」一样。
 * `ts` 永远是服务端时间，不采用 Agent 上报的时钟。
 * `topProcsJson` 只含进程名（`/proc/<pid>/comm`），绝不含命令行参数或环境变量。
 */
export const hostMetrics = sqliteTable(
  "host_metrics",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    nodeId: text("node_id").notNull().default("__local__"),
    ts: integer("ts").notNull(),
    /** linux | win32 | darwin | …，用于解释某些列为何为空 */
    platform: text("platform").notNull().default(""),
    /** 本次增量实际跨越的秒数；首份样本为空 */
    intervalSec: integer("interval_sec"),
    cpuPct: real("cpu_pct"),
    cpuIowaitPct: real("cpu_iowait_pct"),
    cpuCount: integer("cpu_count"),
    load1: real("load1"),
    load5: real("load5"),
    load15: real("load15"),
    memTotalBytes: integer("mem_total_bytes"),
    memAvailableBytes: integer("mem_available_bytes"),
    memUsedPct: real("mem_used_pct"),
    swapTotalBytes: integer("swap_total_bytes"),
    swapUsedBytes: integer("swap_used_bytes"),
    /** 所有挂载点中的最高使用率，由服务端从净化后的 disksJson 重算 */
    diskMaxUsedPct: real("disk_max_used_pct"),
    /** [{ mount, fsType, totalBytes, freeBytes, usedPct }] */
    disksJson: text("disks_json"),
    netRxBytesPerSec: real("net_rx_bytes_per_sec"),
    netTxBytesPerSec: real("net_tx_bytes_per_sec"),
    /** [{ iface, rxBytesPerSec, txBytesPerSec }] */
    netJson: text("net_json"),
    procsTotal: integer("procs_total"),
    procsRunning: integer("procs_running"),
    /** [{ pid, name, cpuPct, rssBytes }]，仅进程名 */
    topProcsJson: text("top_procs_json"),
    uptimeSec: integer("uptime_sec"),
  },
  (t) => [index("idx_host_metrics_node_ts").on(t.nodeId, t.ts)],
);

/** 管理登录和越权访问审计；不得记录令牌、Cookie 或请求体。 */
export const securityAuditLog = sqliteTable(
  "security_audit_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    ts: integer("ts").notNull(),
    eventType: text("event_type").notNull(),
    ok: integer("ok", { mode: "boolean" }).notNull(),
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

/** 目标与标签的多对多关联。 */
export const targetTags = sqliteTable("target_tags", {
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

/** 主机指标阈值告警。 */
export const hostAlerts = sqliteTable(
  "host_alerts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    nodeId: text("node_id").notNull(),
    metricKind: text("metric_kind").notNull(),
    threshold: real("threshold").notNull(),
    currentValue: real("current_value").notNull(),
    consecutiveCount: integer("consecutive_count").notNull().default(1),
    startedAt: integer("started_at").notNull(),
    resolvedAt: integer("resolved_at"),
    summary: text("summary").notNull(),
  },
  (t) => [
    index("idx_host_alerts_node_kind").on(t.nodeId, t.metricKind),
  ],
);

/**
 * 状态页订阅者。
 *
 * 邮箱订阅需要双重确认（confirm via token），Webhook 由管理员添加时自动确认。
 * `verify_token` 用于确认，`unsubscribe_token` 用于退订，均为不可猜测的 UUID。
 */
export const statusSubscribers = sqliteTable(
  "status_subscribers",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** email | webhook */
    type: text("type").notNull(),
    /** 邮箱地址或 Webhook URL */
    endpoint: text("endpoint").notNull(),
    /** Webhook 订阅者的 HMAC 签名密钥 */
    webhookSecret: text("webhook_secret"),
    verifyToken: text("verify_token").notNull(),
    unsubscribeToken: text("unsubscribe_token").notNull(),
    confirmed: integer("confirmed", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at").notNull(),
    confirmedAt: integer("confirmed_at"),
  },
  (t) => [
    uniqueIndex("idx_status_subscribers_endpoint").on(t.type, t.endpoint),
  ],
);
