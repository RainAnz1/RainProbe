# server-ssl 后续开发路线图

> 基线：V1 已交付；本路线图从 V1.1 开始。
> 原则：先提高监控准确性和数据安全，再扩展多节点与资源监控。

## V1.1：探测准确性与可配置性

### HTTP 精细监控（✅ V1.1 已完成）

- [x] 为目标增加显式的 `http` / `https` 协议配置，避免仅按端口猜测。
- [x] 支持路径、请求方法、期望状态码范围和可选 Host 请求头。
- [x] 支持每目标设置超时与重试次数。
- [x] 支持每目标设置连续成功恢复阈值。
- [x] 将 DNS、连接超时、连接拒绝、TLS、HTTP 状态和网络异常分别分类展示。
- [x] 迁移兼容现有目标，并为旧数据提供合理默认值及升级测试。

已可正确监控非标准 HTTPS 端口和非根路径；错误类型可在详情页识别；现有目标升级后
不需要重新创建；宕机事件只有达到目标配置的连续成功次数后才会恢复。

### SSL 正确性（✅ V1.1 已完成）

- [x] 将“成功读取证书”与“证书有效”拆分为不同状态。
- [x] 检查有效期、域名匹配、证书链可信度和自签名证书。
- [x] 展示 SAN、SHA-256 证书指纹和完整证书链的摘要。
- [x] 针对过期、域名不匹配、链不可信、自签名和连接失败分别生成事件和告警。

自动化测试覆盖正常、过期、尚未生效、域名不匹配、自签名、链不可信和连接失败；
并使用真实 TLS 端点验证正常、过期、域名不匹配和自签名结果。页面与告警能明确区分原因。

### IPv6 双栈探测（✅ V1.1 已完成）

- [x] 域名、IPv4、裸 IPv6 与 `[IPv6]` 输入可正确识别和规范化。
- [x] TCP、ICMP、HTTP、SSL 与 GFW 辅助探测正确处理 IPv6 地址。
- [x] Linux Compose 使用 host 网络继承宿主机双栈路由，Web 只监听回环地址并由 Caddy 对外服务。

验收标准：在宿主机 IPv6 出口正常时，worker 容器能够访问纯 IPv6 站点；通过 API 新增纯
IPv6 目标、立即探测、查询成功结果并删除目标。

## V1.2：数据安全与运维

### SQLite 备份与恢复（✅ V1.2 已完成）

- [x] 使用 SQLite 在线备份能力生成一致性备份，不直接复制正在写入的数据库文件。
- [x] 支持定时备份、保留数量、管理端创建/下载和恢复前校验。
- [x] 提供带恢复前快照和失败回滚的离线恢复 CLI，并验证目标、探测数据和事件恢复。

### 版本化数据库迁移（✅ V1.2 已完成）

- [x] 引入 `schema_migrations` 版本记录和顺序执行机制。
- [x] 迁移在 `BEGIN IMMEDIATE` 事务内执行，可重复运行并兼容已有 V1 数据库。
- [x] 测试覆盖旧数据库升级、幂等重跑、数据保留和拒绝应用降级。

### 标签管理（✅ V1.2 已完成）

- [x] 顶部提供标签管理入口，支持新建、重命名和删除。
- [x] 新增与编辑监控目标时从已有标签中选择，删除标签不会删除目标。
- [x] 旧数据库中的自由文本分组自动去重迁移为标签并保持目标关联。

### 运行可观测性（✅ V1.2 已完成）

- [x] 展示应用版本、Git 提交、数据库/备份大小、磁盘空间和各任务最后成功时间。
- [x] 为 Web、worker 与 Caddy 的 Docker 日志设置轮转与大小限制，避免占满磁盘。
- [x] 区分 liveness、readiness 与综合健康，持久化各任务连续失败次数和最近错误。

验收标准：备份可恢复；旧数据库升级不丢数据；磁盘、数据库和任务异常能在 `/system`
识别；Docker 健康检查不会因 worker 尚未启动而形成依赖死锁。

## V1.3：安全与告警管理

### 安全（✅ V1.3 已完成）

- [x] 管理登录失败限流，并记录必要的安全审计信息。
- [x] 增加退出登录、登录状态提示和管理员令牌轮换流程。
- [x] 区分只读访问与管理员操作；所有变更 API 保持默认拒绝策略。
- [x] 公网部署文档提供 Caddy Basic Auth 和应用层认证的完整示例。

> 该实例后续按组织内部用途运行，鉴权由 `AUTH_ENABLED` 控制并**默认关闭**：登录入口在界面隐藏，
> 所有访问者均可执行管理操作。上述能力的代码全部保留，设置 `AUTH_ENABLED=true` 并配置
> `ADMIN_TOKEN` 即可原样恢复。详见 `docs/security.md`。

### 告警

- [x] 在页面展示告警渠道状态，并支持发送测试通知。
- [x] 支持每目标事件类型告警规则、每日静默时段和一次性维护窗口。
- [x] 增加原生飞书群自定义机器人渠道；使用独立 Webhook 与签名配置、飞书消息卡片、
  业务响应校验，并复用现有按渠道去重、失败退避、发送记录和测试通知能力。
- [x] 在「告警设置」中保存和测试飞书机器人，新目标在下一轮后台扫描时执行 SSL 首检。
- [x] 支持持续故障升级通知和可配置升级策略：全局默认阶梯 `ALERT_ESCALATION_STEPS`，
  每目标可覆盖或单独关闭；每轮只通知当前最高等级，复用按渠道去重、失败退避和发送记录。
- [x] 展示各渠道发送记录、失败原因和下一次重试时间。
- [x] 对 Webhook 增加可选签名，便于接入钉钉、企微或自建服务。

验收标准：启用鉴权时未授权请求和暴力登录受到限制；维护窗口不会误告警；渠道失败可追踪并重试；
飞书渠道能在 `/alerts` 显示配置状态并发送测试消息，HTTP 成功但飞书业务码失败时必须记为失败，
Webhook 地址和签名密钥不得通过页面、API、日志或数据库泄露。

## V1.5：多探测节点

- [x] 定义轻量 Agent 注册、鉴权、任务领取和结果上报协议：Pull 模型，
  `/api/agent/register` 签发一次性 Token（SHA-256 存储），Agent 用 `Authorization: Bearer`
  轮询 `/api/agent/tasks`，并向 `/api/agent/results`、`/api/agent/gfw-results` 批量上报。
- [x] 支持国内、海外及不同运营商节点，从多个视角交叉验证可达性：节点带 `region`（cn/overseas）
  与 `isp` 标签，宕机事件需所有活跃节点同时失败才开启、任一节点恢复即关闭。
- [x] GFW 判定基于跨区域结果：`classifyGfwCrossRegion()` 在国内节点全部超时且海外节点可达时
  判为 `confirmed_blocked`，两端均不可达判为 `server_down`；仅单区域节点时回退到单点启发式。
- [x] 节点离线、时钟偏移和重复上报处理：离线节点（`last_seen_at` 超过 600s）不参与事件裁决；
  上报时 `|agentTs - serverNow| > 300s` 拒收且落库一律使用服务端时间；
  同 `(target, node)` 60 秒内重复上报被丢弃。

内置 worker 自动注册为 `__local__` 节点，历史数据通过 `node_id DEFAULT '__local__'` 平滑迁移。
节点在 `/nodes` 页面注册与管理，目标详情页提供「探测节点对比」卡片。

验收标准：至少两个独立节点可以完成同一目标探测；节点离线不会影响主服务；
Dashboard 能按节点对比延迟和可达性。

## V2：平台化能力

- [x] 对外公开的 Status Page 与维护公告：`/status` 与 `/api/status` 无需鉴权，
  只展示显式勾选「在公开状态页展示」的目标，输出对外名称、状态和最近 30 天可用率，
  不暴露主机、端口、证书指纹和探测错误原文；公告支持草稿、生效区间和三档严重程度。
  详见 [status-page.md](status-page.md)。
- [x] 外部通知机器人对接：告警事件以版本化结构化载荷对外输出，支持推送（`bot` 渠道，
  `ALERT_BOT_URL`，复用去重与失败退避）和拉取（`GET /api/integrations/notifications`，
  按 `notification_outbox` 自增 id 作游标，独立 `ALERT_BOT_PULL_TOKEN` 鉴权）两种方式，
  载荷一致并带幂等键，便于独立的飞书/其他机器人项目接入。详见 [integrations.md](integrations.md)。
- [x] 被监控服务器 Agent：CPU、内存、磁盘、负载、网络与进程状态。本轮交付**采集 + 存储 + 展示**，
  阈值告警未实现（见下条）。`host_metrics` 表（迁移 v12）保存 25 个标量列 + 磁盘/网卡/进程三个
  JSON 列；内置 worker 每分钟采集 `__local__` 节点，**零配置即有数据**，远程节点由 Agent 经
  `POST /api/agent/host-metrics` 上报（一次一条样本，服务端时间纪律不允许批量）。
  展示在 `/nodes` 列表摘要和 `/nodes/<id>` 详情页（24 小时 / 7 天曲线、磁盘/网卡/进程明细）。
  保留期 14 天，约 16 MB/节点。详见 [host-metrics.md](host-metrics.md)。
- [x] 主机指标阈值告警：磁盘/内存/负载持续超限时通知。`host_alerts` 表（迁移 v13）跟踪
  node-scoped 告警状态，与 target-scoped `incidents` 互不干扰。每分钟检查一次，连续
  `HOST_ALERT_SUSTAINED_MIN`（默认 5）次超限后发送通知，恢复后发送恢复通知。
  支持升级通知（复用全局 `ALERT_ESCALATION_STEPS`）。详见 [host-metrics.md](host-metrics.md)。
- [x] Status Page 后续：订阅（邮件/Webhook 通知公开事件）与 SLA 报表。
  邮箱订阅走双重确认，Webhook 由管理 API 添加并自动确认。公开目标 down 事件和已发布公告
  触发订阅通知（fire-and-forget）。SLA 报表 `/status/report` 展示 7d/30d/90d 可用率、
  故障次数、总停机和 MTTR。迁移 v14 `status_subscribers` 表。
- [x] 目标多标签、搜索、批量操作和导入导出。
  迁移 v15 `target_tags` junction 表支持多标签关联，保留 `targets.tagId`/`groupName`
  向后兼容。Dashboard 目标表改为客户端组件 `<TargetTable>`，支持搜索（名称/主机/标签）、
  标签 chip 筛选（多选 OR）、状态筛选、全选/批量启停/批量删除/批量设标签。表单标签选择
  改为 chip 多选。导出 `GET /api/targets/export` JSON 附件、导入 `POST /api/targets/import`
  批量校验插入。批量 API `POST /api/targets/batch`（enable/disable/delete/setTags）。
- [x] PostgreSQL 可选后端与横向扩展方案。
  `DATABASE_TYPE=sqlite`（默认）/`postgres` 切换后端，PG 走 `DATABASE_URL` + postgres.js
  连接池。双 Schema（`schema.sqlite.ts` / `schema.pg.ts`）字段名一致、类型按方言适配；
  迁移双轨（`migrate.ts` 15 个 SQLite 迁移 + `migrate-pg.ts` V15 基线，用
  `pg_advisory_xact_lock` 保证多实例并发安全）。全部查询层、API routes、Server Components、
  worker 和 jobs 改为 async/await，SQLite 下 Promise 立即 resolve，行为无变化。
  PG 模式下内置 SQLite 在线备份自动跳过，改用 `pg_dump`。数据迁移工具
  `npm run db:migrate-to-postgres` 按外键顺序全量导入并校验行数。详见 [postgres.md](postgres.md)。

主机指标验收标准：内置节点不做任何配置即在 2~3 分钟内产生多行数据；第一行 `cpu_pct` 允许为
NULL，**第二行起必须是数字**（验证增量基线与模块级单例都正确）；`top_procs_json` 只含
`pid/name/cpuPct/rssBytes` 四个 key，不含任何命令行内容；`agentTs` 偏移 400 秒的上报返回
200 + `reason:"clock_skew"` 且不落库；带 `cmdline` 字段的上报入库后该字段不存在；
主机指标不出现在 `/status` 与 `/api/status` 的任何载荷里。

> ⚠️ **升级说明：迁移 v12 是单向的。** `runMigrations()` 发现库版本高于程序支持版本时会抛
> 「数据库结构版本 N 高于应用支持的 M，拒绝降级启动」，因此**回滚到 v11 及更早的镜像会让
> web 和 worker 全部崩溃循环**。回退路径不是换镜像，而是按
> [backup-restore.md](backup-restore.md) 从升级前的备份恢复数据库。
> 部署前务必先 `npm run db:backup` 并 `npm run db:verify` 校验完整性。

Status Page 验收标准：新目标默认不公开，历史数据库迁移后所有目标保持不公开；
关闭 `STATUS_PAGE_ENABLED` 时 `/status` 返回 404、`/api/status` 返回 404；
公开载荷中不得出现 host、port、证书指纹或事件 `summary` 文本。

## 持续质量要求

- 每个缺陷修复必须添加能复现问题的测试。
- 每个里程碑都要通过 typecheck、lint、单元测试、生产构建和 Docker 冒烟测试。
- 探测与告警的外部请求必须设置超时，单目标失败不能中断整轮任务。
- 页面文案必须明确实验性数据的来源与局限，避免夸大判断能力。
- 任何破坏兼容性的 API 或数据库调整都要记录升级说明。

## 暂不优先

- 在单节点条件下进一步包装“精准 GFW 判断”。没有国内外多节点对照时无法可靠实现。
- 依赖没有稳定契约的第三方“三网”接口作为核心能力。
- 多用户、角色权限、团队与项目隔离等账号体系。本实例面向组织内部使用，不做登录和多租户；
  已实现的登录、签名会话、失败限流与安全审计代码保留在仓库中，由 `AUTH_ENABLED` 控制，
  默认关闭，需要时可直接启用，不再作为后续开发方向投入。
