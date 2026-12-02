# RainProbe Agent 开发说明

本文件供参与 RainProbe（原内部代号 `server-ssl`）开发的 Agent 与贡献者阅读。开始修改前，请同时阅读
`README.md`、`docs/development-plan.md` 和 `docs/roadmap.md`。

## 当前状态

- 离线 / 局域网部署支持使用 GitHub Actions 构建的单镜像，Web 和 worker 共用持久化目录（`DATA_DIR/server-ssl.db` 保持原文件名以向后兼容存量数据卷）。
- 监控由部署机本地发起，支持目标 CRUD、TCP / ICMP / HTTP 探测、SSL 证书监控、标签、事件和告警。
- 可用性探测默认每 5 分钟，在系统页可调整为 1–1440 分钟，Web 和 worker 共用数据目录中的设置文件，当轮失败或重试后才连通时处理告警。连续无重试成功达到目标阈值时恢复。
- Web 与 worker 共用数据库。SQLite 使用 WAL 与 `busy_timeout`。系统页展示应用版本与后台调度健康。
- 访问控制由 `AUTH_ENABLED` 控制：`.env.example` 面向开源公网部署默认设为 `true`（搭配 `ADMIN_TOKEN` 启用签名会话，未填令牌时锁定后台）；受信任内网环境可设为 `false` 免登录运行。
- `/show` 默认关闭，公开字段仅来自管理员逐项选择的别名及本机探测汇总。
- 飞书群机器人可在 `/alerts` 保存与测试。Web 与 worker 共享 `DATA_DIR/feishu-settings.json`，接口返回脱敏状态。
- 可选飞书网关位于 `services/feishu-gateway`。修改该目录时遵循其中的 `AGENTS.md`。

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
- 被墙检测是从部署位置发起的单点启发式检查，结果仅供参考。
- `/api/integrations/notifications` **不得**改用 `isAuthorizedMutation`。它的载荷含 host、port
  和探测错误原文，而该函数在 `AUTH_ENABLED=false` 时对所有访问者放行。必须继续使用独立的
  `ALERT_BOT_PULL_TOKEN` 做恒定时间比较，未配置时返回 404 而不是 401。
- 对外通知载荷（`src/lib/notify-bot.ts` 的 `NotificationPayload`）是版本化契约：只能新增字段，
  不能改变已有字段语义或删除字段。不兼容变更必须提升 `NOTIFICATION_PAYLOAD_VERSION`，
  并同步更新 `docs/integrations.md`。`id` 字段必须始终等于告警去重键，外部消费方依赖它做幂等。
- 新增 `sendTargetAlert` 调用点时必须同时提供 `event` 元数据，否则该通知不会进入对外事件流，
  外部机器人会静默漏掉这类告警。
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

服务器可用性、SSL 证书和告警交付。

更详细的范围、验收标准和暂不实施项见 `docs/roadmap.md`。
