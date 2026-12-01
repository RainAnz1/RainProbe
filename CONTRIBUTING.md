# 贡献指南（Contributing to RainProbe）

欢迎为 **RainProbe** 提交错误报告、功能建议、文档改进或代码 Pull Request！在开始之前，请花几分钟阅读以下开发约定，这能帮助你快速通过 CI 并顺利合入代码。

---

## 目录

- [开发环境准备](#开发环境准备)
- [仓库结构概览](#仓库结构概览)
- [核心工程与架构约束](#核心工程与架构约束)
- [提交代码前的必跑验证](#提交代码前的必跑验证)
- [Commit 与 Pull Request 规范](#commit-与-pull-request-规范)

---

## 开发环境准备

- **Node.js**：`>= 22`（必需，项目及子服务测试运行器均依赖 Node 22 原生特性）
- **系统工具**：本地测试 ICMP 探测需具备系统 `ping` 命令

```bash
# 1. 克隆你的 Fork 仓库
git clone https://github.com/<your-username>/RainProbe.git
cd RainProbe

# 2. 安装依赖
npm ci

# 3. 准备本地开发环境变量（切勿提交 .env）
cp .env.example .env
# 本地调试可将 .env 中的 AUTH_ENABLED 设为 false，或配置测试用 ADMIN_TOKEN

# 4. 启动 Web 面板（终端 1）与后台探测调度器（终端 2）
npm run dev       # http://localhost:3000
npm run worker    # node-cron 独立调度进程
```

如需开发或调试可选的飞书告警网关子服务，请进入 `services/feishu-gateway`：

```bash
cd services/feishu-gateway
npm ci
npm run check
```

---

## 仓库结构概览

```text
RainProbe/
├── src/
│   ├── app/                  # Next.js App Router 页面与 REST API 路由
│   ├── components/           # 前台监控面板与配置表单组件
│   └── lib/
│       ├── db/               # Drizzle 双后端 Schema（SQLite / PostgreSQL）与幂等迁移
│       ├── probes/           # TCP / ICMP / HTTP / SSL 探测器与错误分类器
│       ├── jobs/             # 可用性探测、证书巡检、GFW 启发式检测、告警升级与清理任务
│       ├── alerts.ts         # Telegram / SMTP / Webhook / 飞书卡片发送、去重与退避重试
│       └── notify-bot.ts     # 对外结构化通知契约（Push & Pull Outbox）
├── worker/                   # 独立后台探测与心跳健康检查进程入口
├── deploy/                   # Caddyfile 与离线/局域网 Compose 覆盖文件
├── services/feishu-gateway/  # 独立可选服务：多源签名告警转飞书消息卡片网关
├── docs/                     # 安全、告警、外部机器人契约、PostgreSQL 与架构演进文档
└── tests/                    # 单元与集成测试套件
```

---

## 核心工程与架构约束

为保证监控准确性、升级兼容性与安全性，修改代码时请严格遵守以下项目约束（详见 [AGENTS.md](AGENTS.md)）：

### 1. 主题与样式规范（测试强约束）
- **严禁写死十六进制颜色值，也不要写 `dark:` 变体类名**。
- 深浅两套主题通过 `tailwind.config.ts` 将 `zinc` / `emerald` / `red` / `amber` / `sky` 色阶映射到 `src/app/globals.css` 的 CSS 变量实现，组件直接写 `bg-zinc-900`、`text-zinc-500` 即可自动切换深浅主题。
- 若新增使用某一档色阶，**必须在 `globals.css` 的 `:root` 与 `:root[data-theme="light"]` 两个块同时补齐 RGB 分量变量**（`tests/theme.test.ts` 会自动校验）。图表颜色请通过 `useChartTheme()` 读取 `--chart-*` 变量，SVG 请使用 `fill-*` / `stroke-*` 工具类。

### 2. 数据库迁移与双方言兼容
- SQLite 迁移以 `src/lib/db/migrate.ts` 的版本化幂等 SQL 为准，PostgreSQL 对应 `src/lib/db/migrate-pg.ts`；`schema.sqlite.ts` 与 `schema.pg.ts` 必须严格对齐（`tests/pg-config.test.ts` 会校验）。
- 结构变更必须兼容已有存量数据库升级，不能只修改初始 `CREATE TABLE IF NOT EXISTS`。
- 不得破坏未恢复事件的偏唯一约束：**同一目标、同一事件类型最多只能存在一个未恢复事件**。

### 3. 鉴权与向后兼容契约
- 新增所有管理变更类 API **必须经过 `isAuthorizedMutation(req)`**（即使内网模式下 `AUTH_ENABLED=false` 会放行，也绝不能省略调用）。
- `/api/integrations/notifications` **严禁改用 `isAuthorizedMutation`**，必须继续使用独立的 `ALERT_BOT_PULL_TOKEN` 做恒定时间比较，未配置时返回 `404`。
- 对外通知载荷（`src/lib/notify-bot.ts` 的 `NotificationPayload`）与 Webhook 签名头（`X-Server-SSL-Timestamp` / `X-Server-SSL-Signature`）属于 1.x 版本化兼容契约：**只能新增字段，不得修改已有字段语义或删除字段**；新增 `sendTargetAlert` 调用点时必须同时提供 `event` 元数据。
- 单目标探测或单渠道告警必须设置超时并捕获异常，**绝不能让单个目标故障终止整轮 worker 任务**。

### 4. 严防敏感数据入库
- 严禁在源码、测试 Fixture、快照或文档中使用真实飞书/Telegram Webhook、真实密钥令牌、私人邮箱或真实内网服务器 IP。测试请统一使用 `example.com`、`*.invalid` 及 RFC 5737 文档测试网段（`192.0.2.0/24`、`198.51.100.0/24`、`203.0.113.0/24`）。

---

## 提交代码前的必跑验证

提交 PR 前请在本地完整执行以下命令并确保零报错（Dockerfile 构建与 GitHub Actions CI 会执行完全相同的门禁）：

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

若修改了 `services/feishu-gateway` 目录，还需同步遵循 [`services/feishu-gateway/AGENTS.md`](services/feishu-gateway/AGENTS.md) 并执行：

```bash
cd services/feishu-gateway && npm run check
```

---

## Commit 与 Pull Request 规范

- **Commit Message**：推荐使用语义化前缀，例如：
  - `feat: 支持自定义 HTTP 请求超时上限`
  - `fix: 修复跨午夜静默窗口边界判定`
  - `docs: 补充 PostgreSQL 连接池调优说明`
  - `test: 增加 IPv6 TLS SNI 校验用例`
- **Pull Request**：
  1. 保持单一职责，避免在一个 PR 中混入无关重构。
  2. 新功能或缺陷修复请附带对应的自动化测试（缺陷修复需包含可复现原问题的回归测试）。
  3. 涉及配置项、API 或部署变更时，请同步更新 `README.md`、`.env.example` 与 `docs/` 下对应文档。
