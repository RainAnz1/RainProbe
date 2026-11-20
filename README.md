# server-ssl

自托管的「服务器可用性 + SSL 证书」监控探针网站。

![CI](https://github.com/xiaoyu-rainy-studio/server-ssl/actions/workflows/ci.yml/badge.svg)

## 核心能力

- **延迟监控**：从部署主机按可配置间隔探测（默认 5 分钟）（TCPing / ICMP / HTTP），支持每目标超时与重试，记录延迟历史与可用率
- **HTTP 精细监控**：可显式选择 HTTP/HTTPS，配置路径、GET/HEAD、期望状态码范围和可选 Host 请求头
- **IPv4/IPv6 双栈**：域名、IPv4 和纯 IPv6 目标均可执行 TCP、ICMP、HTTP 与 SSL 探测
- **标签管理**：顶部标签管理支持新建、重命名和删除，新增或编辑目标时可直接选择
- **故障诊断与恢复**：区分 DNS、超时、拒绝连接、TLS、HTTP 状态和网络错误；恢复连续成功阈值可按目标配置
- **SSL 证书监控**：分别验证有效期、域名、信任链与自签名状态，展示 SAN、SHA-256 指纹和证书链摘要，到期前分级告警
- **被墙检测（实验）**：TCP/HTTP/ICMP 全部超时启发式判定「疑似被墙」，连续 3 次才升级为事件
- **事件与告警**：宕机/恢复、证书临期或无效、疑似被墙自动生成事件流；支持每目标事件类型开关、每日静默、一次性维护窗口和持续故障分级升级通知，渠道（Telegram、邮件、Webhook、飞书）可测试并追踪失败重试；另提供结构化通知出口供外部机器人推送或拉取
- **Dashboard**：总览页 + 单目标详情页（延迟曲线、可用率、证书信息、事件时间线），深色/浅色主题一键切换，默认跟随系统偏好并记住选择
- **运行健康**：系统页展示版本、Git 提交、数据库连接、worker 心跳及各任务最后成功、耗时与连续失败；提供存活/就绪/综合健康检查
- **访问安全**：默认不启用登录，面向组织内部使用；需要时可一键启用管理员签名会话、登录失败限流、令牌无中断轮换和安全审计

## 技术栈

Next.js 16 (App Router) · React 19 · TypeScript · Tailwind CSS · SQLite (better-sqlite3) + Drizzle ORM · node-cron 独立 worker · Recharts · Docker Compose + Caddy

## 快速部署（Docker Compose，推荐）

在一台 VPS 上：

```bash
git clone https://github.com/xiaoyu-rainy-studio/server-ssl.git
cd server-ssl
cp .env.example .env        # 按需填写告警渠道与域名
GIT_COMMIT=$(git rev-parse --short HEAD) docker compose up -d --build
```

- Compose 面向 Linux 部署并使用 host 网络继承宿主机 IPv4/IPv6 路由；Web 仅监听 `127.0.0.1:3000`，Caddy 对外提供 80/443
- `web` 健康后才启动 `worker` 与 Caddy；总览页会显示后台调度服务的实时心跳状态
- `/system` 展示版本和后台调度详情；Compose 默认将每个容器日志限制为 3 个、每个 10 MiB
- `.env` 中把 `DOMAIN` 设为你的域名（如 `probe.example.com`），Caddy 自动签发 HTTPS；留 `:80` 则走 HTTP
- SQLite 数据库和探测间隔配置保存在 `./data`，更新镜像时继续挂载该目录
- 默认不启用登录（`AUTH_ENABLED=false`），任何能访问站点的人都可以新增/删除监控目标。
  适合内网或组织内部使用；公网部署请设置 `AUTH_ENABLED=true` 并配置强随机 `ADMIN_TOKEN`，
  或按[安全配置文档](docs/security.md)启用 Caddy `basic_auth`

纯 IPv6 目标要求 Linux 宿主机自身已有可用 IPv6 地址、默认路由和 DNS。可先运行
`curl -6 https://v6.ident.me` 验证；如果宿主机不可达，应用容器也无法代替网络提供 IPv6 出口。
IPv6 地址可填写裸地址或 `[IPv6]`，系统会统一保存为不带方括号的形式。

### x86-64 NAS 内网部署

在 GitHub Actions 对 `main` 手动运行 CI，下载 `server-ssl-nas-linux-amd64` 制品。在 NAS 上保留
`docker-compose.yml` 和 `deploy/compose.nas.yml`，并在同目录的 `.env`
设置 `GIT_COMMIT`（制品对应提交的前 12 位）和 `NAS_BIND_IP`（NAS 的内网 IPv4 地址）。
在该目录验证并加载解压后的镜像压缩包，再用支持 `!reset` 的 Docker Compose 启动。

```bash
sha256sum -c server-ssl-nas-linux-amd64.sha256
docker load -i server-ssl-nas-linux-amd64.tar.gz
docker compose -p server-ssl-nas -f docker-compose.yml -f deploy/compose.nas.yml up -d --no-build --pull never
```

面板直接监听 `http://NAS_BIND_IP:8765`。面板和探测进程共用一个镜像，局域网与 WireGuard 客户端
通过 NAS 的内网地址访问。请保持路由器上的 8765 公网端口转发关闭。监控数据、飞书和探测间隔配置保存在部署目录的 `data/` 中。更新时保持该目录挂载不变。

## 访问控制与告警配置

在面板打开「告警设置」，粘贴飞书群自定义机器人的 Webhook，按需填写签名密钥，然后保存并发送测试通知。
添加域名或 IP 和 TLS 端口时，开启「监控 SSL 证书」和「SSL 证书」告警。后台每 5 分钟检查新目标和有未恢复证书告警的目标，每日 04:00 全量检查。
检查发现证书临期、无效或恢复时发送对应通知。面板设置即时生效，优先于下表中的飞书环境变量。

在「系统 → 探测设置」可填写 1–1440 的整数分钟，默认 5 分钟。后台从最近一轮开始时间按新间隔安排下轮。探测超时或失败时，当轮立即发送不可用告警。重试后才连通时，当轮发送连接不稳定告警。
同一故障的同类告警按渠道去重，达到目标配置的连续无重试成功次数后发送恢复通知。
飞书卡片展示事件、域名或 IP、持续时间、北京时间快照和明细。恢复卡片以「【恢复】」开头并显示异常总时长。

| 变量 | 说明 |
|---|---|
| `AUTH_ENABLED` | 鉴权总开关，默认 `false`：不启用登录，任何访问者都可执行管理操作。设为 `true` 并配置 `ADMIN_TOKEN` 即可恢复登录 |
| `ADMIN_TOKEN` | 管理令牌（仅在 `AUTH_ENABLED=true` 时生效）；登录后浏览器保存不含原始令牌的签名 HttpOnly 会话 |
| `ADMIN_TOKEN_PREVIOUS` | 无中断轮换期间临时接受的旧令牌，验证新令牌后应立即清空 |
| `ADMIN_SESSION_DAYS` | 管理会话天数，范围 1-30，默认 30 |
| `LOGIN_RATE_LIMIT_MAX` / `LOGIN_RATE_LIMIT_WINDOW_SECONDS` | 每来源 IP 的登录失败阈值与窗口，默认 5 次 / 900 秒 |
| `ALLOW_UNAUTHENTICATED_MUTATIONS` | 旧内网部署临时兼容开关；仅在 `AUTH_ENABLED=true` 且未配置令牌时有意义 |
| `ALERT_TELEGRAM_BOT_TOKEN` / `ALERT_TELEGRAM_CHAT_ID` | Telegram Bot 通知 |
| `ALERT_SMTP_HOST/PORT/USER/PASS/FROM/TO` | 邮件通知（465 端口走 SSL） |
| `ALERT_WEBHOOK_URL` | 通用 Webhook，POST `{title, body, ts}` |
| `ALERT_WEBHOOK_SECRET` | 可选 Webhook HMAC-SHA256 签名密钥 |
| `ALERT_FEISHU_WEBHOOK_URL` | 飞书群自定义机器人 Webhook 地址（地址含凭据，请勿泄露） |
| `ALERT_FEISHU_SECRET` | 可选飞书签名密钥；启用后按飞书规范生成 timestamp 与 sign |
| `ALERT_BOT_URL` | 外部通知机器人接收地址，POST 结构化通知载荷；留空不推送 |
| `ALERT_BOT_SECRET` | 可选通知机器人 HMAC-SHA256 签名密钥 |
| `ALERT_BOT_PULL_TOKEN` | 通知拉取接口的 Bearer 令牌；留空时 `/api/integrations/notifications` 返回 404 |
| `ALERT_ESCALATION_STEPS` | 持续故障升级阶梯（分钟，逗号分隔、严格递增，最多 5 级）；默认 `30,120,360`，留空表示全局关闭 |

未配置的渠道自动跳过；同一事件按渠道独立去重，失败按 1 分钟、5 分钟、15 分钟、1 小时、6 小时上限退避，
不会因另一个渠道成功而停止重试。飞书设置和测试通知位于 `/alerts`，渠道状态和最近 100 条发送记录通过 `/api/admin/alerts` 查询。
每个目标可在新增/编辑页分别控制宕机、SSL 与被墙辅助告警，设置可跨午夜的每日静默时段和维护截止时间；
被抑制期间探测、历史数据和事件仍正常记录，维护或静默结束后仍持续的故障会恢复通知。
宕机和疑似被墙事件还会按故障时长逐级升级通知，阶梯可按目标覆盖或单独关闭；每轮只通知当前最高等级，
因此长维护窗口结束后不会一次性补发一串过期的低等级通知。详见 `docs/alerts.md`。

### 飞书告警网关

[飞书告警网关](services/feishu-gateway/README.md)位于本仓库的 `services/feishu-gateway`。
需要接入 Alertmanager、Grafana、Sentry 或按来源转发到不同飞书群时，可在该目录独立部署。
现有 `server-ssl` 使用 `ALERT_WEBHOOK_URL` 和共享签名密钥接入网关。面板直发飞书可通过「告警设置」启用。

其他需要结构化事件的消费者可以使用 `ALERT_BOT_URL` 推送或 `GET /api/integrations/notifications`
拉取。两者载荷一致并带幂等键，详见[接口契约](docs/integrations.md)。

## 本地开发

```bash
npm install
npm run dev        # Web: http://localhost:3000
npm run worker     # 探测调度进程（另一个终端）
npm test           # 单元测试
npm run typecheck && npm run lint
```

需要 Node.js ≥ 22。ICMP 探测依赖系统 `ping` 命令。

### 主题配色

深色与浅色两套配色都写在 `src/app/globals.css` 的 CSS 变量里，`tailwind.config.ts` 把
`zinc/emerald/red/amber/sky` 五套色阶指向这些变量。**因此组件里照常写 `bg-zinc-900`、
`text-zinc-500` 就行，不需要写 `dark:` 变体**，切换主题只是换一组变量值。

两件事需要留意：

- 新增色阶档位（比如开始用 `bg-sky-450`）时，`:root` 和 `:root[data-theme="light"]`
  两个块都要补上变量。少写一个不会报错，只会让那个类名**静默失效**——
  `tests/theme.test.ts` 有一条断言守着这个。
- 图表用色走 `--chart-*` 变量，由 `src/lib/chart-theme.ts` 的 `useChartTheme()` 读出来给
  recharts。**不要在组件里写死十六进制**，写死的颜色换主题时不会变。

## 调度任务

| 任务 | 周期 | 说明 |
|---|---|---|
| 可用性探测 | 默认每 5 分钟，可在系统页设为 1–1440 分钟 | TCP / ICMP / HTTP；当轮失败或重试后才连通即处理告警 |
| SSL 检查 | 每 5 分钟首检或复查未恢复告警，每日 04:00 全量检查 | 读取证书链，记录签发者/有效期，分级告警 |
| 被墙检测 | 每 30 分钟 | TCP 80/443 + HTTP + ICMP，全部超时计 1 次，连续 3 次判疑似被墙 |

## API 概览

```
GET    /api/health                              综合健康（数据库、worker、任务）
GET    /api/health/live                         Web 存活检查（不依赖数据库）
GET    /api/health/ready                        Web 就绪检查（数据库可用）
GET    /api/auth/session                        当前访问角色与认证配置（不返回秘密）
POST   /api/auth/login                          管理令牌登录（失败限流）
DELETE /api/auth/login                          退出管理员会话
GET    /api/admin/probe-settings                读取探测间隔（需管理授权）
PUT    /api/admin/probe-settings                更新探测间隔，JSON { intervalMinutes: 5 }（需管理授权）
GET    /api/admin/security-audit                最近安全审计（需管理授权）
GET    /api/admin/alerts                        告警渠道状态与发送记录（需管理授权）
POST   /api/admin/alerts                        向指定渠道发送测试通知（需管理授权）
GET    /api/admin/alerts/feishu                 飞书配置和签名状态（需管理授权）
PUT    /api/admin/alerts/feishu                 保存飞书 Webhook 与可选签名密钥（需管理授权）
DELETE /api/admin/alerts/feishu                 清除面板设置并回退到环境变量（需管理授权）
GET    /api/tags                                标签列表
POST   /api/tags                                新建标签（需管理授权）
PATCH  /api/tags/:id                            重命名标签（需管理授权）
DELETE /api/tags/:id                            删除标签并解除目标关联（需管理授权）
GET    /api/overview                            总览统计
GET    /api/targets                             目标列表（含状态/延迟/证书摘要）
POST   /api/targets                             新建目标（需管理授权）
PATCH  /api/targets/:id                         编辑目标（需管理授权）
DELETE /api/targets/:id                         删除目标（需管理授权）
POST   /api/targets/:id/check                   立即探测一次（需管理授权）
GET    /api/targets/:id/probes?range=24h|7d|30d 延迟序列（分桶）
GET    /api/targets/:id/ssl                     证书历史
GET    /api/targets/:id/incidents               事件列表
GET    /api/integrations/notifications          外部机器人拉取结构化通知（独立 Bearer 令牌）
```

## 文档

- 📋 [开发计划 V1](docs/development-plan.md) — 技术选型、架构、数据模型、里程碑与实施记录
- 🧭 [后续开发路线图](docs/roadmap.md) — 当前范围与后续优先级
- 🔐 [访问控制与令牌轮换](docs/security.md) — 默认权限、登录限流、审计和 Caddy Basic Auth
- 🔔 [告警渠道与 Webhook 签名](docs/alerts.md) — 渠道配置、测试通知、失败重试与签名校验
- 🤝 [外部通知机器人对接](docs/integrations.md) — 结构化通知载荷契约、推送签名、拉取游标与接收端实现建议
- 🤖 [Agent 开发说明](AGENTS.md) — 后续开发者与 Agent 必须遵守的项目约束和验证流程
