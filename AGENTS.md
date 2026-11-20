# server-ssl Agent 开发说明

本文件供后续在其他设备上参与开发的 Agent/开发者阅读。开始修改前，请同时阅读
`README.md`、`docs/development-plan.md` 和 `docs/roadmap.md`。

## 当前状态

- V1 核心功能已经完成：目标 CRUD、TCP/ICMP/HTTP 探测、SSL 检查、事件、告警、
  GFW 启发式检查、亚太第三方节点延迟、Dashboard、Docker Compose 部署。
- V1.1 HTTP 精细配置已支持显式协议、路径、GET/HEAD、期望状态码、Host 请求头、
  每目标超时、重试、恢复阈值和结构化错误分类；旧 SQLite 数据库会幂等补列并保留已有目标。
- V1.1 SSL 正确性已完成：证书获取与有效性分离，检查日期、域名、信任链和自签名，
  保存 SAN、SHA-256 指纹与证书链摘要，并按具体原因生成事件和告警。
- IPv6 双栈已完成：Linux Compose 使用 host 网络继承宿主机双栈路由，Web 仅监听
  `127.0.0.1:3000`；目标输入和全部核心探测支持域名、IPv4 与纯 IPv6。
- V1.2 数据安全已完成：SQLite 在线备份支持定时保留、校验、下载与离线恢复；数据库
  迁移由 `schema_migrations` 记录并在事务内顺序执行。恢复流程见 `docs/backup-restore.md`。
- V1.2 标签管理已完成：`tags` 是标签数据源，`targets.tag_id` 保存关联；旧
  `group_name` 仅为兼容字段，标签重命名/删除时必须同步更新。
- V1.2 运行可观测性已完成：`/system` 展示运行、存储和任务状态；`job_statuses`
  持久化任务结果；`/api/health/live`、`/api/health/ready` 与 `/api/health` 语义不可混用。
- V1.3 安全加固已完成但**默认不启用**：鉴权总开关 `AUTH_ENABLED` 默认 `false`，界面隐藏登录
  入口、登录接口返回 409、所有访问者都是管理员。登录页、签名会话、失败限流和
  `security_audit_log` 审计代码全部保留，设置 `AUTH_ENABLED=true` 并配置 `ADMIN_TOKEN`
  即可原样恢复，不需要改动源码。账号体系不再作为后续开发方向，见 `docs/roadmap.md` 暂不优先。
- V1.3 告警管理第一阶段已完成：告警按渠道独立去重和退避，Webhook 可使用
  `ALERT_WEBHOOK_SECRET` 进行 HMAC-SHA256 签名。渠道状态、测试通知与发送记录由
  `/api/admin/alerts` 提供。
- V1.3 飞书群自定义机器人渠道已完成：独立 `sendFeishu` 发送器使用消息卡片和飞书签名规范，
  业务响应完整校验，复用现有去重、退避和发送记录；12 项专项测试覆盖全部场景。
- 飞书群机器人可在 `/alerts` 保存与测试。Web 与 worker 共享 `DATA_DIR/feishu-settings.json`，
  接口只返回脱敏状态，未保存时回退到环境变量。每 5 分钟扫描未检查过证书的新目标，
  证书全量检查继续在每日 04:00 运行。
- 可选飞书网关位于 `services/feishu-gateway`，有独立的依赖、Compose 配置及 API 契约。
  修改时遵循子目录的 `AGENTS.md`。根 CI 同时验证监控站和网关。
- 每目标告警规则已支持总开关、事件类型开关、每日静默和一次性维护窗口；抑制仅影响通知，
  不能停止探测、SSL/GFW 检查或事件记录。
- 持续故障升级通知已完成：宕机与被墙事件按故障时长升级，阶梯由 `ALERT_ESCALATION_STEPS`
  提供全局默认，每目标可覆盖或单独关闭；每轮只通知当前最高等级，去重键为
  `<kind>:escalate:<事件 id>:L<等级>`，复用按渠道去重、失败退避与发送记录。
- V2 公开状态页已完成：`/status` 与 `/api/status` 不经鉴权，只展示 `targets.public_enabled`
  为真且已启用的目标，输出对外名称、状态、最近 30 天逐日可用率与当前故障开始时间；
  `announcements` 表提供维护公告，支持草稿、生效区间和 info/maintenance/incident 三档。
  管理界面在 `src/app/(dashboard)/` 路由组内，状态页不在该组，因此不渲染任何管理入口。
- V1.5 多探测节点已完成：`probe_nodes` 表 + `probe_results.node_id` / `gfw_checks.node_id`
  （迁移 v10，默认值 `__local__`，历史数据自动归属内置节点）。远程 Agent 用 Pull 模型，
  `/api/agent/tasks` 领任务、`/api/agent/results` 与 `/api/agent/gfw-results` 批量上报。
  宕机事件需所有活跃节点同时失败才开启、任一节点恢复即关闭；GFW 由
  `classifyGfwCrossRegion()` 做跨区域判定，国内全阻断 + 海外可达才是 `confirmed_blocked`。
  节点在 `/nodes` 管理，Agent 客户端在 `agent/`。
- Web 与 worker 共用 SQLite，使用 WAL 和 `busy_timeout` 支持双进程读写。- worker 每分钟写入心跳；`/api/health` 检查数据库并返回 worker 状态。
- Docker Compose 在 Web 健康后才启动 worker 和 Caddy，Web/worker 均有健康检查。
- 外部通知机器人对接已完成：`notification_outbox`（迁移 v11）作为对外事件流，
  `sendAlert()` 在渠道循环前写入，因此不配置任何推送渠道时拉取方仍能拿到完整事件。
  推送走第 5 个渠道 `bot`（`ALERT_BOT_URL`），拉取走
  `GET /api/integrations/notifications`（`ALERT_BOT_PULL_TOKEN`）。契约见 `docs/integrations.md`。
- `docs/roadmap.md` 是后续开发优先级和验收标准的唯一主路线图。
- V2 主机资源监控已完成（采集 + 展示 + 阈值告警）：`host_metrics` 表（迁移 v12）保存
  CPU、内存、磁盘、负载、网络吞吐与进程 Top。内置 worker 每分钟采集 `__local__` 节点，
  **零配置即有数据**；远程节点由 Agent 经 `POST /api/agent/host-metrics` 上报（一次一条样本，
  不做批量）。读取走 `GET /api/nodes/:id/metrics`，展示在 `/nodes` 列表摘要和
  `/nodes/<id>` 详情页。采集器 `src/lib/host/metrics.ts` 只用 Node 内置模块，
  净化逻辑在 `src/lib/host/ingest.ts`。`host_alerts` 表（迁移 v13）跟踪 node-scoped 阈值告警，
  连续超限 `HOST_ALERT_SUSTAINED_MIN` 分钟后通知，恢复后发恢复通知。契约见 `docs/host-metrics.md`。
- V2 状态页订阅与 SLA 报表已完成：`status_subscribers`（迁移 v14）支持邮箱（双重确认）
  和 Webhook（管理员添加自动确认）两种订阅。公开目标 down 事件和已发布公告触发 fire-and-forget
  通知。SLA 报表 `/status/report` 和 `/api/status/report` 展示 7d/30d/90d 可用率、
  故障次数、总停机时长和 MTTR。维护任务清理 7 天未确认的订阅。
- 深色 / 浅色主题切换已完成：两套配色以 CSS 变量形式并存于 `src/app/globals.css`，
  `tailwind.config.ts` 把五套色阶指向这些变量，因此组件类名两套主题通用。当前选择写在
  `<html data-theme>`，由根布局 `<head>` 里的同步内联脚本（`src/lib/theme.ts` 的
  `THEME_INIT_SCRIPT`）在首次绘制前落位以消除闪烁，`ThemeToggle` 和 `useChartTheme()`
  都把这个属性当外部 store 订阅，不另存一份 React state。

## 开发约束

- Node.js 版本必须不低于 22。
- 数据库结构以 `src/lib/db/migrate.ts` 的幂等 SQL 为准，
  `src/lib/db/schema.ts` 必须与其保持一致。修改结构时必须兼容已有数据库，不能只改
  `CREATE TABLE IF NOT EXISTS`。
- 不能破坏未恢复事件的唯一约束：同一目标、同一事件类型最多一个未恢复事件。
- 探测失败必须返回可展示的错误文本，不能让单个目标异常终止整轮 worker。
- 新管理员类 API 必须继续经过 `isAuthorizedMutation`。即使当前 `AUTH_ENABLED=false` 时它一律
  放行，也不能省略这个调用，否则重新启用鉴权后会出现绕过缺口。
- 不要删除登录、签名会话、限流和安全审计的实现。它们是被开关关闭，不是被废弃。
- 公开状态页（`/status`、`/api/status`）面向组织外访问者，任何情况下都不得输出 host、port、
  证书指纹、探测错误原文或事件 `summary`。事件 `summary` 由 `lastError` 拼装，含主机和错误详情，
  绝不能进入公开载荷。新增公开字段时必须同步扩展 `tests/status-page.test.ts` 的泄露断言。
- 目标默认不公开：`public_enabled` 默认 `0`，迁移不得自动公开任何已有目标。
- GFW 和第三方节点结果只能标注为实验性参考，不能宣称为中国三网的确定结论。
- 探测节点 Token 只在注册和轮换时明文返回一次，数据库只保存 SHA-256
  （`probe_nodes.token_hash`）。任何情况下都不得把明文 Token 写入日志、事件、告警正文、
  API 列表响应、测试快照或仓库文件；`/api/agent/nodes` 等列表接口不能返回 `token_hash`。
- Agent 上报的数据一律视为不可信输入：`ts` 必须使用服务端时间（agent 时钟偏移超过 300 秒
  直接拒收），`errorKind` 等枚举字段必须在服务端校验并回退到服务端分类，不能直接落库。
- 事件裁决只统计活跃节点（`last_seen_at` 在 600 秒内）。新增裁决逻辑时必须保持
  「离线节点不参与」这一性质，否则僵尸节点会永久阻塞事件关闭。内置 `__local__` 节点
  不可删除，也不会被 `runMaintenance()` 的 30 天未见自动停用逻辑影响。
- `/api/integrations/notifications` **不得**改用 `isAuthorizedMutation`。它的载荷含 host、port
  和探测错误原文，而该函数在 `AUTH_ENABLED=false` 时对所有访问者放行。必须继续使用独立的
  `ALERT_BOT_PULL_TOKEN` 做恒定时间比较，未配置时返回 404 而不是 401。
- 对外通知载荷（`src/lib/notify-bot.ts` 的 `NotificationPayload`）是版本化契约：只能新增字段，
  不能改变已有字段语义或删除字段。不兼容变更必须提升 `NOTIFICATION_PAYLOAD_VERSION`，
  并同步更新 `docs/integrations.md`。`id` 字段必须始终等于告警去重键，外部消费方依赖它做幂等。
- 新增 `sendTargetAlert` 调用点时必须同时提供 `event` 元数据，否则该通知不会进入对外事件流，
  外部机器人会静默漏掉这类告警。
- **主机指标只记进程名，绝不采集命令行。** 进程名只能取 `/proc/<pid>/comm`，任何情况下都不得
  读取 `/proc/<pid>/cmdline`、`/proc/<pid>/environ` 或启动参数——命令行里经常带
  `--password=`、`--token=` 和数据库 DSN。服务端入库必须按 key 白名单**重建**对象
  （`pid/name/cpuPct/rssBytes`），不能把 agent 发来的进程对象原样序列化。
  `tests/host-metrics.test.ts` 有一条扫描 `metrics.ts` 源码的 `/cmdline/i` 断言守着这条，
  不得为了「排查方便」放宽。
- **主机指标里 `null` 永远不能变成 `0`。** CPU 使用率和网络速率是两次采样的增量；首次采样、
  计数器回绕、采样间隔 ≤ 0 或 > 600 秒时必须是 `null`。写 `0` 会让「没有数据」在图上和
  「机器很闲」长得一样。这条要在采集器、`sanitizeHostMetricsSample()`、
  `bucketHostMetricSeries()` 和图表的 `connectNulls={false}` 四层同时守住，
  任何一层用 `Number(x) || 0` 都会破坏它。
- **主机指标上报一律不可信。** `ts` 恒为服务端时间（`agentTs` 只用于比较偏移，偏移 > 300 秒
  拒收）；`mem_used_pct` / `disk_max_used_pct` 等聚合值必须由净化后的输入服务端重算，
  丢弃 agent 给的值；所有数值经有限性与范围校验。业务性拒收返回 200 + `reason`，
  **不能返回 4xx**——agent 的 `safeRun` 会把抛出当成传输失败做 30s→300s 退避，
  连带拖住同一循环里的探测和 GFW 定时器。主机指标数据任何情况下都不得进入
  `/status` 或 `/api/status`。
- **颜色只能用 Tailwind 色阶类名，不能写死十六进制。** 深浅两套主题靠
  `tailwind.config.ts` 把 `zinc/emerald/red/amber/sky` 指向 `globals.css` 里的 CSS 变量实现，
  所以组件照常写 `bg-zinc-900`、`text-zinc-500`，**不需要也不应该写 `dark:` 变体**。
  新用一档色阶时必须在 `:root` 和 `:root[data-theme="light"]` 两个块同时补变量——
  缺一个不会报错，只会让该类名静默失效，`tests/theme.test.ts` 守着这条。
  图表等只吃颜色字符串的场景走 `--chart-*` 变量和 `useChartTheme()`，
  SVG 用 `fill-*` / `stroke-*` 工具类，都不要写死颜色值。
- 新功能需要同步更新 README、API/部署文档和相关测试。

## 必须执行的验证

```bash
npm ci
npm run typecheck
npm run lint
npm test
npm run build
docker compose config -q
docker compose up -d --build
curl -fsS http://127.0.0.1/api/health
```

如果 `npm run typecheck` 被修改，必须同步更新本文件和 CI。部署验收还应完成一次
“新增目标 → 立即探测 → 查询数据 → 删除测试目标”的闭环。

## 当前优先级

1. Status Page 订阅与 SLA 报表、目标多标签与批量操作。

更详细的范围、验收标准和暂不实施项见 `docs/roadmap.md`。
