# RainProbe 飞书告警网关（server-reminder-feishu）

一个轻量的告警网关，接收 [`RainProbe`](../../README.md)（完全兼容原 `server-ssl` V1 签名协议）
及其他服务器监控程序（Alertmanager、Grafana、Sentry、通用脚本）发出的 HMAC 签名 Webhook，将告警转换为飞书群自定义机器人的交互式消息卡片。

网关随 `RainProbe` 仓库分发。以下安装、测试和 Docker Compose 命令都在
`services/feishu-gateway` 目录执行。

当前稳定版本为 `v1.4.0`。机器可读接口定义见 [`docs/openapi.json`](docs/openapi.json)，1.x
兼容政策见 [`docs/api-compatibility.md`](docs/api-compatibility.md)。

## 为什么单独部署

`server-ssl` 负责探测、事件判定、渠道去重和失败退避；本项目只负责入口验签与飞书投递。
飞书机器人凭据因此可以集中保存在网关中，未来其他监控系统也可以复用这一服务。

```text
server-ssl ──签名 Webhook──> server-reminder-feishu ──消息卡片──> 飞书群机器人
```

## 安全与投递语义

- 严格验证 `X-Server-SSL-Timestamp` 和 `X-Server-SSL-Signature`。
- 签名内容为 `<timestamp>.<原始 JSON 请求体>`，算法为 HMAC-SHA256。
- 默认拒绝与网关时间相差超过 300 秒的请求。
- 只有飞书 HTTP 状态及业务响应码都成功时才返回 200。
- 飞书失败时返回 502，由 `server-ssl` 现有退避机制继续重试。
- 通用入口使用 `source + id` 做成功投递幂等，同一事件重复请求不会重复通知。
- 可为不同告警来源配置独立入口密钥，并将其路由到不同飞书群。
- 支持 server-ssl、通用入口和来源专用适配器不中断服务地轮换验签密钥。
- 可选的管理接口提供脱敏投递历史，便于排查成功、重复和失败请求。
- 可选的来源令牌桶限流阻止通知风暴，并提供受保护的 Prometheus 指标。
- 按飞书路由隔离连续故障并短暂熔断，避免飞书异常时持续占用连接和放大请求。
- 原生接收 Grafana Alerting Webhook，将仪表盘、面板和静默地址加入飞书告警卡片。
- 原生接收 Sentry Issue、Error、Issue Alert 和 Metric Alert Webhook。
- Webhook 地址和密钥不会出现在配置状态、日志或仓库中。

## 本地运行

需要 Node.js 22 或更高版本。

```bash
npm ci
cp .env.example .env
# 编辑 .env，填写共享密钥与飞书机器人配置
npm run dev
```

验证：

```bash
npm run check
```

## Docker Compose 部署

```bash
cp .env.example .env
# 编辑 .env
docker compose up -d --build
curl -fsS http://127.0.0.1:3100/health/ready
```

Compose 默认只将服务发布到宿主机 `127.0.0.1:3100`。生产环境应通过 Caddy、Nginx 或其他
反向代理提供 HTTPS，不建议把容器端口直接暴露到公网。

从旧仓库迁移的部署可沿用原来的 `.env`、反向代理和数据卷。迁移步骤见
[生产运行手册](docs/production-runbook.md#从独立仓库迁移)。

## 接口

### `POST /api/v1/alerts/server-ssl`

请求体与 `server-ssl` 当前通用 Webhook 完全兼容：

```json
{"title":"服务器异常","body":"example.com 探测失败","ts":1700000000}
```

必需请求头：

```text
Content-Type: application/json
X-Server-SSL-Timestamp: 1700000000
X-Server-SSL-Signature: sha256=<64 位十六进制 HMAC>
```

响应：

- `200`：飞书确认接收成功。
- `400/401/413/415`：载荷、签名或请求格式无效，不应重试。
- `502`：飞书投递失败，或该飞书路由处于熔断状态；熔断响应带 `Retry-After`，上游应退避重试。
- `429`：已启用来源限流且额度暂时耗尽，按照 `Retry-After` 响应头稍后重试。

### 健康检查

- `GET /health/live`：进程存活。
- `GET /health/ready`：配置已在启动时验证，服务可以接收告警。

进程收到 `SIGTERM` 或 `SIGINT` 后会先进入 draining 状态：liveness 继续返回 200，readiness 和新
投递返回带 `Retry-After` 的 503。经过 `SHUTDOWN_DRAIN_MS` 后停止监听，并最多等待到
`SHUTDOWN_GRACE_MS` 让在途飞书请求完成。Compose 的停止宽限期比应用关闭期限更长。

### `GET /api/v1/admin/deliveries`

只读查询最近的投递结果。接口默认关闭，只有设置至少 32 字节的 `ADMIN_API_TOKEN` 后才启用，
并要求独立的管理凭据：

```text
Authorization: Bearer <ADMIN_API_TOKEN>
```

支持 `limit`（1-100，默认 50）、`before`（上一页返回的 `nextCursor`）、`source` 和
`status=delivered|duplicate|failed|rate_limited`。响应只包含序号、请求 ID、来源、适配器、结果、时间和
SHA-256 事件摘要；不会返回告警标题、正文、原始事件 ID、Webhook 地址或密钥。示例：

```bash
curl -fsS \
  -H "Authorization: Bearer $ADMIN_API_TOKEN" \
  "https://reminder.example.com/api/v1/admin/deliveries?source=server-ssl&limit=20"
```

历史记录写入是辅助能力。即使历史数据库写入失败，已经由飞书确认成功的请求仍返回 200，避免
上游因管理功能故障重复发送通知。

### `POST /api/v1/admin/test-delivery`

用于部署后验证默认或命名飞书路由。接口默认关闭，只有设置独立的 `TEST_API_TOKEN` 后才启用：

```bash
curl -fsS -X POST \
  -H "Authorization: Bearer $TEST_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"route":"ops"}' \
  https://reminder.example.com/api/v1/admin/test-delivery
```

省略 `route` 或写为 `default` 时测试默认机器人。请求体只允许 `route`，消息标题和正文由网关固定
生成，不能借此发送任意内容。每个路由受 `TEST_DELIVERY_COOLDOWN_SECONDS` 独立限制，过快请求返回
429；投递失败也会进入冷却，避免故障期间重复轰炸飞书。结果写入脱敏历史和固定 `adapter=test`
指标，但不会公开路由名或机器人地址，历史事件摘要也不由路由名派生。

### `GET /metrics`

Prometheus 文本指标端点默认关闭。配置独立的 `METRICS_API_TOKEN` 后，通过 Bearer Token 抓取：

```yaml
scrape_configs:
  - job_name: server-reminder-feishu
    metrics_path: /metrics
    authorization:
      type: Bearer
      credentials_file: /run/secrets/reminder_metrics_token
    static_configs:
      - targets: [reminder.example.com]
```

指标包含进程运行时间、限流器当前跟踪的来源数量、按固定 `adapter` 和 `outcome` 标签统计的投递计数、
飞书请求结果与耗时直方图，以及当前熔断路由数和熔断拒绝总数。指标不会输出来源名、告警内容、
飞书路由或凭据，避免用户输入导致标签基数失控。

仓库提供可直接加载的 [`observability/prometheus-rules.yml`](observability/prometheus-rules.yml)，包含
网关失联、路由熔断、投递失败率、飞书 P95 延迟和来源限流告警。Prometheus 的 `job_name` 应保持为
`server-reminder-feishu`，并在配置中加载规则文件：

```yaml
rule_files:
  - /etc/prometheus/rules/server-reminder-feishu.yml
```

[`observability/grafana-dashboard.json`](observability/grafana-dashboard.json) 可从 Grafana 的 Dashboard
导入页面直接加载，导入时选择对应的 Prometheus 数据源。面板只使用固定的 `job`、`adapter`、
`outcome` 和直方图 `le` 标签，不使用来源名或飞书路由作为时间序列标签。

### 部署验收

升级后可以运行默认无副作用的验收工具，它只检查版本、readiness 和受保护指标，不会发送飞书消息：

```bash
REMINDER_BASE_URL=http://127.0.0.1:3100 \
METRICS_API_TOKEN="$METRICS_API_TOKEN" \
npm run verify:deployment
```

只有明确需要端到端验证时才启用固定内容测试投递：

```bash
RUN_TEST_DELIVERY=true \
TEST_API_TOKEN="$TEST_API_TOKEN" \
TEST_ROUTE=default \
npm run verify:deployment
```

工具不会输出管理令牌、响应正文或目标地址。不要把真实令牌直接写入命令历史，应从受控环境或
Secret 文件导出。

### 飞书故障保护

网关按默认或命名飞书路由分别累计连续投递失败。默认连续失败 5 次后熔断 60 秒，期间不请求飞书，
而是返回 `502`、固定错误码 `feishu_circuit_open` 和 `Retry-After`。冷却结束后只允许一个探测请求：
成功即恢复并清零失败计数，失败则重新进入冷却。熔断状态只保存在内存中，重启后清空；上游仍负责
有界退避和最终重试，网关不会建立第二层无限重试队列。设置 `FEISHU_CIRCUIT_FAILURE_THRESHOLD=0`
可关闭该能力。

### 来源限流

设置 `RATE_LIMIT_REQUESTS_PER_MINUTE` 可启用按来源令牌桶限流。额度只在完成鉴权、载荷校验且
确实需要调用飞书时消耗；幂等重复请求仍返回 `200` 和 `duplicate: true`。不同来源独立计数，
超限返回 `429` 和 `Retry-After`，失败或限流请求不会写入成功幂等缓存。默认值 `0` 保持限流关闭。

### `POST /api/v1/alerts`

供服务器 Agent、脚本或其他监控服务使用。该接口默认关闭，只有设置
`GENERIC_WEBHOOK_SECRET` 后才启用：

```json
{
  "id": "disk-alert-20260915-001",
  "source": "node-agent",
  "severity": "warning",
  "title": "磁盘空间不足",
  "body": "/data 使用率达到 90%",
  "ts": 1700000000
}
```

`severity` 支持 `info`、`success`、`warning`、`critical`，对应不同的飞书卡片颜色。
签名算法与 `server-ssl` 一致，但使用独立请求头：

```text
X-Alert-Timestamp: 1700000000
X-Alert-Signature: sha256=<64 位十六进制 HMAC>
```

相同 `source + id` 在幂等窗口内成功投递后，再次请求会返回 200 和
`"duplicate": true`。失败请求不会进入成功缓存，可以使用相同 ID 重试。成功记录保存在
SQLite `reminder.db` 中，容器或进程重启后仍然有效；数据库只保存幂等键和时间，不保存完整告警正文或密钥。

### `POST /api/v1/alerts/:source`

推荐多个系统接入时使用来源专用入口。例如 `node-agent` 调用：

```http
POST /api/v1/alerts/node-agent
```

该入口使用 `GENERIC_SOURCES_JSON` 中 `node-agent` 自己的密钥验签，并要求请求体中的
`source` 同样是 `node-agent`。不同来源不共享密钥，也无法伪装成另一个已配置来源。

使用下面两项单行 JSON 配置路由：

```env
FEISHU_ROUTES_JSON={"ops":{"webhookUrl":"https://open.feishu.cn/open-apis/bot/v2/hook/<ops-token>","secret":"<ops-feishu-secret>"},"dev":{"webhookUrl":"https://open.feishu.cn/open-apis/bot/v2/hook/<dev-token>"}}
GENERIC_SOURCES_JSON={"node-agent":{"secret":"<至少32字节的新密钥>","previousSecret":"<轮换期间的旧密钥>","route":"ops"},"sentry":{"secret":"<另一个至少32字节的密钥>","route":"dev"}}
```

`route` 留空或写为 `default` 时使用 `FEISHU_WEBHOOK_URL`。命名路由引用
`FEISHU_ROUTES_JSON` 中的机器人。健康接口只返回路由和来源数量，不返回名称、地址或密钥。

### Webhook 密钥平滑轮换

每个入口最多接受当前密钥和一把临时旧密钥，二者都必须至少 32 字节且不能相同。轮换时：

1. 在网关中把新密钥设为当前密钥、旧密钥设为 previous，并重启网关。
2. 将 `server-ssl`、Alertmanager、Grafana、Sentry 或其他来源切换到新密钥。
3. 验证新密钥投递成功后，从网关删除 previous 并再次重启。

`server-ssl` 使用 `SERVER_SSL_WEBHOOK_SECRET_PREVIOUS`，根通用入口使用
`GENERIC_WEBHOOK_SECRET_PREVIOUS`，来源专用入口及 Alertmanager、Grafana、Sentry 使用
`GENERIC_SOURCES_JSON` 中的 `previousSecret`。上一把密钥不能单独启用入口；网关不会通过健康接口、
日志、错误响应或数据库公开当前或旧密钥。管理接口令牌不在该轮换机制范围内。

### `POST /api/v1/adapters/alertmanager/:source`

接收 Prometheus Alertmanager 官方 Webhook V4 载荷，将告警分组转换为飞书卡片。它复用
`GENERIC_SOURCES_JSON` 的来源密钥和机器人路由，但鉴权方式是：

```text
Authorization: Bearer <来源密钥>
```

Alertmanager 的通用 HTTP 配置原生支持 Bearer 凭据。建议使用凭据文件，并始终通过 HTTPS 调用网关：

```yaml
receivers:
  - name: feishu-gateway
    webhook_configs:
      - url: https://reminder.example.com/api/v1/adapters/alertmanager/prometheus
        send_resolved: true
        max_alerts: 20
        timeout: 10s
        http_config:
          authorization:
            type: Bearer
            credentials_file: /run/secrets/reminder_gateway_token
```

网关会将 `firing` 映射为对应严重级别，将 `resolved` 映射为绿色恢复卡片。相同分组、状态和
告警指纹在 `ALERTMANAGER_DEDUP_SECONDS` 内只发送一次；窗口结束后仍允许 Alertmanager 的
`repeat_interval` 再次提醒。载荷格式和 `http_config` 以
[Alertmanager 官方配置文档](https://prometheus.io/docs/alerting/latest/configuration/)为准。

### `POST /api/v1/adapters/grafana/:source`

接收 Grafana Alerting 默认 JSON Webhook，并复用 `GENERIC_SOURCES_JSON` 中对应来源的密钥和
飞书路由。网关按照 Grafana 官方 HMAC 规则校验原始请求体：

```text
X-Grafana-Alerting-Signature-Timestamp: <Unix 秒时间戳>
X-Grafana-Alerting-Signature: hex(HMAC-SHA256(secret, timestamp + ":" + rawBody))
```

在 Grafana 的 Webhook Contact Point 中配置本服务地址：

```text
https://reminder.example.com/api/v1/adapters/grafana/grafana-prod
```

然后启用 HMAC Signature，Secret 填写 `GENERIC_SOURCES_JSON` 中 `grafana-prod` 的来源密钥，
Header 使用默认值 `X-Grafana-Alerting-Signature`，Timestamp Header 设置为
`X-Grafana-Alerting-Signature-Timestamp`。生产环境必须通过 HTTPS 调用。

如果使用文件配置 Contact Point，关键配置如下：

```yaml
contactPoints:
  - orgId: 1
    name: feishu-gateway
    receivers:
      - uid: feishu_gateway
        type: webhook
        settings:
          url: https://reminder.example.com/api/v1/adapters/grafana/grafana-prod
          httpMethod: POST
          maxAlerts: "20"
          hmacConfig:
            secret: ${GRAFANA_REMINDER_SECRET}
            header: X-Grafana-Alerting-Signature
            timestampHeader: X-Grafana-Alerting-Signature-Timestamp
```

网关支持 `firing` 和 `resolved`，并映射告警名称、实例、摘要、当前值、Dashboard、Panel 及
Silence URL；非 HTTP(S) 链接会被丢弃。相同分组、状态和指纹在 `GRAFANA_DEDUP_SECONDS` 内只
投递一次。字段及签名规则参见
[Grafana 官方 Webhook 文档](https://grafana.com/docs/grafana/latest/alerting/configure-notifications/manage-contact-points/integrations/webhook-notifier/)。

### `POST /api/v1/adapters/sentry/:source`

接收 Sentry Integration Platform 的告警 Webhook，并复用 `GENERIC_SOURCES_JSON` 中对应来源的
密钥和飞书路由。创建 Sentry Internal Integration 时，将 Webhook URL 配置为：

```text
https://reminder.example.com/api/v1/adapters/sentry/sentry-prod
```

将 Sentry 生成的 Client Secret 填入 `GENERIC_SOURCES_JSON` 中 `sentry-prod` 的 `secret`。网关按
官方规则使用 Client Secret 对原始请求体计算 HMAC-SHA256，并和以下请求头进行常量时间比较：

```text
Sentry-Hook-Signature: <64 位十六进制 HMAC>
Sentry-Hook-Resource: issue | error | event_alert | metric_alert
```

支持 Issue、Error、Issue Alert 和 Metric Alert 的创建、触发、警告、严重、解决、归档及分派通知。
卡片包含项目、环境、事件标识、位置和 Sentry HTTP(S) 链接，但不会复制 Actor 或用户信息。Sentry
签名协议不带时间戳，因此相同资源、动作和事件会在 `SENTRY_DEDUP_SECONDS` 内持久化去重；生产环境
必须使用 HTTPS，并妥善保管和定期轮换 Client Secret。载荷与签名规则参见
[Sentry 官方 Webhook 文档](https://docs.sentry.io/product/integrations/integration-platform/webhooks/)。

飞书侧发送格式遵循
[飞书开放平台自定义机器人使用指南](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot)：
使用 `interactive` 消息卡片，可选启用飞书机器人签名，并同时检查 HTTP 状态和飞书业务响应码。

## 与 server-ssl 联动

在本项目 `.env` 中配置：

```env
SERVER_SSL_WEBHOOK_SECRET=<至少 32 字节的共享密钥>
FEISHU_WEBHOOK_URL=<飞书群自定义机器人 Webhook>
FEISHU_SECRET=<可选，飞书机器人签名密钥>
```

在 `server-ssl` 的 `.env` 中配置相同的共享密钥：

```env
ALERT_WEBHOOK_URL=https://reminder.example.com/api/v1/alerts/server-ssl
ALERT_WEBHOOK_SECRET=<相同的共享密钥>
```

如果所有飞书通知都通过本项目发送，请在 `server-ssl` 的告警设置中清除已有飞书直发配置，
并将 `ALERT_FEISHU_WEBHOOK_URL` 和 `ALERT_FEISHU_SECRET` 留空，避免重复投递。
重新构建并启动后，可调用 `server-ssl` 的 `POST /api/admin/alerts`，发送
`{"channel":"webhook"}` 完成端到端验收。该接口使用监控站的管理授权。

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---:|---|
| `HOST` | `0.0.0.0` | HTTP 监听地址 |
| `PORT` | `3000` | HTTP 监听端口 |
| `TZ` | `Asia/Shanghai` | 飞书卡片时间显示时区 |
| `DATA_DIR` | `./data` | SQLite 数据目录 |
| `SHUTDOWN_DRAIN_MS` | `1000` | 终止信号后用于反向代理摘流的等待时间，0-60000 毫秒 |
| `SHUTDOWN_GRACE_MS` | `10000` | 在途请求完成的总关闭期限，1000-120000 毫秒且必须大于摘流时间 |
| `SERVER_SSL_WEBHOOK_SECRET` | 无 | 必填，共享 HMAC 密钥，至少 32 字节 |
| `SERVER_SSL_WEBHOOK_SECRET_PREVIOUS` | 空 | 可选，轮换期间临时接受的上一把 server-ssl 密钥，至少 32 字节 |
| `GENERIC_WEBHOOK_SECRET` | 空 | 可选，通用告警入口的独立 HMAC 密钥，至少 32 字节 |
| `GENERIC_WEBHOOK_SECRET_PREVIOUS` | 空 | 可选，通用入口上一把密钥，必须与当前通用密钥同时配置 |
| `FEISHU_ROUTES_JSON` | 空 | 可选，命名飞书机器人路由的单行 JSON |
| `GENERIC_SOURCES_JSON` | 空 | 可选，来源当前密钥、临时 `previousSecret` 及目标路由的单行 JSON |
| `WEBHOOK_MAX_CLOCK_SKEW_SECONDS` | `300` | 最大允许时间偏差 |
| `IDEMPOTENCY_TTL_SECONDS` | `86400` | 通用告警成功投递的持久化幂等时间 |
| `IDEMPOTENCY_MAX_ENTRIES` | `10000` | 幂等缓存最大记录数 |
| `ALERTMANAGER_DEDUP_SECONDS` | `300` | Alertmanager 相同分组的短期去重窗口 |
| `GRAFANA_DEDUP_SECONDS` | `300` | Grafana 相同分组的短期去重窗口 |
| `SENTRY_DEDUP_SECONDS` | `300` | Sentry 相同资源、动作和事件的短期去重窗口 |
| `ADMIN_API_TOKEN` | 空 | 可选，只读投递历史 API 的 Bearer Token，至少 32 字节 |
| `HISTORY_RETENTION_DAYS` | `30` | 脱敏投递历史保留天数，1-365 |
| `HISTORY_MAX_ENTRIES` | `10000` | 脱敏投递历史最大记录数，100-100000 |
| `METRICS_API_TOKEN` | 空 | 可选，Prometheus `/metrics` 的独立 Bearer Token，至少 32 字节 |
| `TEST_API_TOKEN` | 空 | 可选，固定内容测试投递接口的独立 Bearer Token，至少 32 字节 |
| `TEST_DELIVERY_COOLDOWN_SECONDS` | `30` | 同一飞书路由测试投递的冷却时间，5-3600 秒 |
| `RATE_LIMIT_REQUESTS_PER_MINUTE` | `0` | 每个来源每分钟允许的实际投递数，0 表示关闭 |
| `RATE_LIMIT_MAX_SOURCES` | `1000` | 内存令牌桶最多跟踪的来源数，10-100000 |
| `FEISHU_WEBHOOK_URL` | 无 | 必填，飞书群机器人地址 |
| `FEISHU_SECRET` | 空 | 可选，飞书机器人签名密钥 |
| `FEISHU_TIMEOUT_MS` | `10000` | 飞书请求超时，100-60000 毫秒 |
| `FEISHU_CIRCUIT_FAILURE_THRESHOLD` | `5` | 同一路由连续失败熔断阈值；0 表示关闭 |
| `FEISHU_CIRCUIT_COOLDOWN_SECONDS` | `60` | 熔断冷却秒数，5-3600；结束后单探测 |

Compose 使用名为 `reminder-data` 的 Docker 卷保存 SQLite 数据。删除或重建容器不会丢失幂等记录和
脱敏投递历史；
删除该卷会清除记录，因此执行 `docker compose down -v` 前应确认不再需要这些数据。

生产升级、健康检查、SQLite 备份恢复和回滚步骤见
[`docs/production-runbook.md`](docs/production-runbook.md)。
