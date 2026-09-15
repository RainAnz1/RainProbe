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
- V1.3 告警管理第一阶段已完成：`/alerts` 展示渠道状态、测试通知与发送记录；告警按
  渠道独立去重和退避，Webhook 可使用 `ALERT_WEBHOOK_SECRET` 进行 HMAC-SHA256 签名。
- V1.3 飞书群自定义机器人渠道已完成：独立 `sendFeishu` 发送器使用消息卡片和飞书签名规范，
  业务响应完整校验，复用现有去重、退避和发送记录；12 项专项测试覆盖全部场景。
- 每目标告警规则已支持总开关、事件类型开关、每日静默和一次性维护窗口；抑制仅影响通知，
  不能停止探测、SSL/GFW 检查或事件记录。
- 持续故障升级通知已完成：宕机与被墙事件按故障时长升级，阶梯由 `ALERT_ESCALATION_STEPS`
  提供全局默认，每目标可覆盖或单独关闭；每轮只通知当前最高等级，去重键为
  `<kind>:escalate:<事件 id>:L<等级>`，复用按渠道去重、失败退避与发送记录。
- V2 公开状态页已完成：`/status` 与 `/api/status` 不经鉴权，只展示 `targets.public_enabled`
  为真且已启用的目标，输出对外名称、状态、最近 30 天逐日可用率与当前故障开始时间；
  `announcements` 表提供维护公告，支持草稿、生效区间和 info/maintenance/incident 三档。
  管理界面在 `src/app/(dashboard)/` 路由组内，状态页不在该组，因此不渲染任何管理入口。
- Web 与 worker 共用 SQLite，使用 WAL 和 `busy_timeout` 支持双进程读写。- worker 每分钟写入心跳；`/api/health` 检查数据库并返回 worker 状态。
- Docker Compose 在 Web 健康后才启动 worker 和 Caddy，Web/worker 均有健康检查。
- `docs/roadmap.md` 是后续开发优先级和验收标准的唯一主路线图。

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

1. 多探测节点 Agent、公开状态页、多用户与服务器资源监控。

更详细的范围、验收标准和暂不实施项见 `docs/roadmap.md`。
