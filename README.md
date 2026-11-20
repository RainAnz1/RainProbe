# server-ssl

自托管的「服务器可用性 + SSL 证书」监控探针网站。

![CI](https://github.com/xiaoyu-rainy-studio/server-ssl/actions/workflows/ci.yml/badge.svg)

## 核心能力

- **延迟监控**：每 5 分钟对目标服务器探测一次（TCPing / ICMP / HTTP），支持每目标超时与重试，记录延迟历史与可用率
- **HTTP 精细监控**：可显式选择 HTTP/HTTPS，配置路径、GET/HEAD、期望状态码范围和可选 Host 请求头
- **IPv4/IPv6 双栈**：域名、IPv4 和纯 IPv6 目标均可执行 TCP、ICMP、HTTP 与 SSL 探测
- **标签管理**：顶部标签管理支持新建、重命名和删除，新增或编辑目标时可直接选择
- **故障诊断与恢复**：区分 DNS、超时、拒绝连接、TLS、HTTP 状态和网络错误；恢复连续成功阈值可按目标配置
- **SSL 证书监控**：分别验证有效期、域名、信任链与自签名状态，展示 SAN、SHA-256 指纹和证书链摘要，到期前分级告警
- **被墙检测（实验）**：TCP/HTTP/ICMP 全部超时启发式判定「疑似被墙」，连续 3 次才升级为事件
- **亚太节点延迟（实验）**：通过 check-host.net 公共接口从香港/新加坡/东京等最接近中国大陆的观察点 ping 目标（参考值；该服务无大陆节点，不代表三网运营商真实链路）
- **多探测节点**：内置 worker 自动作为 `__local__` 节点，可另行注册国内/海外 Agent 节点交叉验证；宕机需全部活跃节点同时失败才开启事件，被墙判定升级为跨区域确认
- **主机资源监控**：节点每分钟自报 CPU、内存、磁盘、负载、网络吞吐与进程 Top（仅进程名，不采集命令行参数），内置节点零配置即有数据；没有增量基线时记 `null` 而非 0，图上断线而不是画成「机器很闲」
- **事件与告警**：宕机/恢复、证书临期或无效、疑似被墙自动生成事件流；支持每目标事件类型开关、每日静默、一次性维护窗口和持续故障分级升级通知，渠道（Telegram、邮件、Webhook、飞书）可测试并追踪失败重试；另提供结构化通知出口供外部机器人推送或拉取
- **Dashboard**：总览页 + 单目标详情页（延迟曲线、可用率、证书信息、事件时间线），深色/浅色主题一键切换，默认跟随系统偏好并记住选择
- **公开状态页**：`/status` 对外展示勾选公开的目标，含整体横幅、最近 30 天逐日可用率条和维护公告；支持邮箱订阅（双重确认）和管理员添加 Webhook 订阅，公开目标故障/恢复和已发布公告自动通知订阅者；`/status/report` 提供 7d/30d/90d SLA 可用率报表；只输出对外名称、状态和可用率，不暴露主机、端口或错误详情
- **运行健康**：系统页展示版本、Git 提交、数据库/备份/磁盘占用、worker 心跳及各任务最后成功、耗时与连续失败；提供存活/就绪/综合健康检查
- **数据安全**：SQLite 一致性在线备份、自动保留、校验/下载、离线恢复与版本化迁移
- **访问安全**：默认不启用登录，面向组织内部使用；需要时可一键启用管理员签名会话、登录失败限流、令牌无中断轮换和安全审计

## 技术栈

Next.js 16 (App Router) · React 19 · TypeScript · Tailwind CSS · SQLite (better-sqlite3) + Drizzle ORM · node-cron 独立 worker · Recharts · Docker Compose + Caddy

## 快速部署（Docker Compose，推荐）

在一台 VPS 上（建议海外，探测视角说明见下）：

```bash
git clone https://github.com/xiaoyu-rainy-studio/server-ssl.git
cd server-ssl
cp .env.example .env        # 按需填写告警渠道与域名
GIT_COMMIT=$(git rev-parse --short HEAD) docker compose up -d --build
```

- Compose 面向 Linux 部署并使用 host 网络继承宿主机 IPv4/IPv6 路由；Web 仅监听 `127.0.0.1:3000`，Caddy 对外提供 80/443
- `web` 健康后才启动 `worker` 与 Caddy；总览页会显示后台调度服务的实时心跳状态
- `/system` 展示运行和存储详情；Compose 默认将每个容器日志限制为 3 个、每个 10 MiB
- `.env` 中把 `DOMAIN` 设为你的域名（如 `probe.example.com`），Caddy 自动签发 HTTPS；留 `:80` 则走 HTTP
- 数据存储在 `./data/server-ssl.db`（SQLite，WAL 模式），升级时备份该目录即可
- 默认不启用登录（`AUTH_ENABLED=false`），任何能访问站点的人都可以新增/删除监控目标和下载备份。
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
通过 NAS 的内网地址访问。请保持路由器上的 8765 公网端口转发关闭。监控数据保存在部署目录的 `data/` 中。

### 探测视角说明

平台从**部署位置**发起探测，并可叠加多个远程探测节点：

- 部署在海外：延迟/可用率反映海外视角；「被墙检测」可发现国内不可达迹象
- 部署在国内：视角反转，判定逻辑需自行调整
- 亚太节点延迟来自 check-host.net 公共接口（香港/新加坡/东京等观察点），仅作参考
- 注册国内 + 海外探测节点后，被墙判定会从单点启发式升级为跨区域确认

### 多探测节点（V1.5）

内置 worker 自动作为 `__local__` 节点上报。要增加远程视角：

1. 在 `/nodes` 页面注册节点，选择区域（国内/海外）并填写运营商，保存一次性 Token
2. 在探测机上拉取本仓库并运行 Agent：

```bash
AGENT_SERVER_URL=https://<你的服务器地址> \
AGENT_TOKEN=<注册时返回的 Token> \
npx tsx agent/index.ts
```

Agent 环境变量：`AGENT_PROBE_INTERVAL`（默认 300 秒）、`AGENT_GFW_INTERVAL`（默认 1800 秒）、
`AGENT_TASK_REFRESH_INTERVAL`（默认 900 秒）、`AGENT_CONCURRENCY`（默认 8）、
`AGENT_HOST_METRICS`（默认 `true`）、`AGENT_HOST_METRICS_INTERVAL`（默认 60 秒）。

判定规则：宕机事件需所有活跃节点同时失败才开启、任一节点恢复即关闭；
国内节点全部超时且海外节点可达时，被墙判定为「确认被墙」。
节点静默超过 600 秒即退出事件裁决，不会阻塞事件关闭。

### 主机资源监控（V2）

内置 worker 每分钟采集一次本机的 CPU、内存、磁盘、负载、网络吞吐和进程 Top，**无需任何配置**；
远程节点由 Agent 按相同口径上报。数据在 `/nodes` 列表显示一行摘要，完整明细和 24 小时 / 7 天
曲线在 `/nodes/<节点 ID>` 详情页。

三条硬约束：进程只记 `/proc/<pid>/comm` 的名字，**绝不采集命令行参数与环境变量**；
CPU 与网速缺少增量基线时一律记 `null` 而不是 0；上报数据全部不可信，`ts` 恒用服务端时间、
聚合值服务端重算、按 key 白名单重建对象。

| 变量 | 默认 | 说明 |
|---|---|---|
| `HOST_METRICS_PROC_ROOT` | `/proc` | procfs 挂载点；容器里指向宿主机 procfs 才能看到真实进程 |
| `HOST_METRICS_ROOT_FS` | `/` | 磁盘统计根前缀；容器里指向宿主机根文件系统才能看到真实磁盘 |
| `HOST_METRICS_DISK_MOUNTS` | 自动发现 | 逗号分隔的挂载点白名单 |
| `HOST_METRICS_NET_IFACES` | 自动发现 | 逗号分隔的网卡白名单 |
| `HOST_METRICS_TOP_PROCESSES` | `5` | 记录的进程数，`0` 表示不采集进程，上限 10 |

Docker 下 CPU/内存/负载/网络开箱即用就是宿主机数值，但**磁盘和进程列表默认看到的是容器自己的**，
需要挂载 `/proc:/hostproc:ro` 和 `/:/hostfs:ro`（`docker-compose.yml` 里有注释掉的示例）。
数据保留 14 天，约 16 MB/节点。详见 [主机资源监控文档](docs/host-metrics.md)。

## 访问控制与告警配置

在面板打开「告警设置」，粘贴飞书群自定义机器人的 Webhook，按需填写签名密钥，然后保存并发送测试通知。
添加域名或 IP 和 TLS 端口时，开启「监控 SSL 证书」和「SSL 证书」告警。后台每 5 分钟扫描新目标，
首检发现证书临期或无效时即可发送通知。面板设置即时生效，优先于下表中的飞书环境变量。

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
| `HOST_ALERT_ENABLED` | 主机阈值告警开关，默认 `true`；设为 `false` 可只采集不告警 |
| `HOST_ALERT_DISK_PCT` | 磁盘使用率阈值（%），默认 `90`，范围 50-99 |
| `HOST_ALERT_MEM_PCT` | 内存使用率阈值（%），默认 `90`，范围 50-99 |
| `HOST_ALERT_LOAD_RATIO` | 5 分钟负载与 CPU 核数的比值阈值，默认 `2`，范围 1-10 |
| `HOST_ALERT_SUSTAINED_MIN` | 连续超限多少分钟后通知，默认 `5`，范围 1-30 |
| `STATUS_PAGE_ENABLED` | 公开状态页开关，默认 `true`；设为 `false` 时 `/status` 与 `/api/status` 返回 404 |
| `STATUS_PAGE_TITLE` | 公开状态页标题，默认「服务状态」 |
| `STATUS_PAGE_DESCRIPTION` | 公开状态页副标题，留空不显示（会原样公开展示） |
| `STATUS_SUBSCRIBE_ENABLED` | 状态页订阅开关，默认 `true`；设为 `false` 时隐藏订阅表单并禁用订阅 API |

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
| 延迟探测 | 每 5 分钟 | TCPing（可选 ICMP/HTTP），每目标超时与重试可配置，连续 3 次失败判定宕机 |
| SSL 检查 | 每 5 分钟扫描新目标，每日 04:00 全量检查 | 读取证书链，记录签发者/有效期，分级告警 |
| 被墙检测 | 每 30 分钟 | TCP 80/443 + HTTP + ICMP，全部超时计 1 次，连续 3 次判疑似被墙 |
| 亚太节点延迟 | 每 6 小时 | check-host.net 亚太观察点 ping，失败静默跳过 |
| 主机指标 | 每分钟 | 采集本机 CPU、内存、磁盘、负载、网络与进程 Top，写入 `__local__` 节点 |
| 数据清理 | 每小时 | 按保留策略清理：探测原始数据 30 天、主机指标 14 天、事件 90 天、GFW/节点 180 天、SSL 快照 1 年、告警与通知事件流 90 天；连续 30 天未上报的远程节点自动停用 |
| SQLite 备份 | 每日 03:00 | 在线生成一致性快照，立即校验，默认保留最近 14 份 |

## API 概览

```
GET    /api/health                              综合健康（数据库、worker、任务、磁盘）
GET    /api/status                              公开状态页数据（无需鉴权，不含主机与错误详情）
GET    /api/status/report                       SLA 可用率报表（无需鉴权，?period=7d|30d|90d）
POST   /api/status/subscribe                    邮箱订阅状态通知（无需鉴权，双重确认）
GET    /api/status/subscribe/confirm             确认订阅（?token=xxx）
GET    /api/status/subscribe/unsubscribe         退订（?token=xxx）
GET    /api/health/live                         Web 存活检查（不依赖数据库）
GET    /api/health/ready                        Web 就绪检查（数据库可用）
GET    /api/auth/session                        当前访问角色与认证配置（不返回秘密）
POST   /api/auth/login                          管理令牌登录（失败限流）
DELETE /api/auth/login                          退出管理员会话
GET    /api/admin/security-audit                最近安全审计（需管理授权）
GET    /api/admin/alerts                        告警渠道状态与发送记录（需管理授权）
POST   /api/admin/alerts                        向指定渠道发送测试通知（需管理授权）
GET    /api/admin/alerts/feishu                 飞书配置和签名状态（需管理授权）
PUT    /api/admin/alerts/feishu                 保存飞书 Webhook 与可选签名密钥（需管理授权）
DELETE /api/admin/alerts/feishu                 清除面板设置并回退到环境变量（需管理授权）
GET    /api/admin/announcements                 公告列表，含草稿（需管理授权）
POST   /api/admin/announcements                 新建公告（需管理授权）
PATCH  /api/admin/announcements/:id             修改公告（需管理授权）
DELETE /api/admin/announcements/:id             删除公告（需管理授权）
GET    /api/admin/subscribers                   订阅者列表（需管理授权）
POST   /api/admin/subscribers                   添加 Webhook 订阅者（需管理授权）
DELETE /api/admin/subscribers/:id               删除订阅者（需管理授权）
GET    /api/admin/backups                       备份列表（需管理授权）
POST   /api/admin/backups                       立即创建备份（需管理授权）
GET    /api/admin/backups/:name                 下载备份（需管理授权）
POST   /api/admin/backups/:name/verify          校验备份（需管理授权）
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
GET    /api/targets/:id/routes                  三网记录
GET    /api/integrations/notifications          外部机器人拉取结构化通知（独立 Bearer 令牌）
GET    /api/agent/nodes                         探测节点列表（含在线状态与主机指标摘要）
POST   /api/agent/register                      注册探测节点，返回一次性 Token（需管理授权）
PATCH  /api/agent/nodes/:id                     编辑节点名称/区域/运营商/启用状态（需管理授权）
DELETE /api/agent/nodes/:id                     删除节点，内置节点不可删除（需管理授权）
POST   /api/agent/nodes/:id/rotate-token        轮换节点 Token（需管理授权）
GET    /api/nodes/:id/metrics?range=24h|7d|30d  节点主机资源序列（分桶）与最新快照
GET    /api/agent/tasks                         Agent 领取探测任务（Agent Bearer Token）
POST   /api/agent/results                       Agent 批量上报探测结果（Agent Bearer Token）
POST   /api/agent/gfw-results                   Agent 批量上报被墙检测结果（Agent Bearer Token）
POST   /api/agent/host-metrics                  Agent 上报一条主机指标样本（Agent Bearer Token）
```

## 文档

- 📋 [开发计划 V1](docs/development-plan.md) — 技术选型、架构、数据模型、里程碑与实施记录
- 🧭 [后续开发路线图](docs/roadmap.md) — V1.1 至 V2 的优先级、范围与验收标准
- 💾 [SQLite 备份与恢复](docs/backup-restore.md) — 自动备份配置、下载、校验与恢复演练
- 🔐 [访问控制与令牌轮换](docs/security.md) — 默认权限、登录限流、审计和 Caddy Basic Auth
- 🔔 [告警渠道与 Webhook 签名](docs/alerts.md) — 渠道配置、测试通知、失败重试与签名校验
- 🤝 [外部通知机器人对接](docs/integrations.md) — 结构化通知载荷契约、推送签名、拉取游标与接收端实现建议
- 📢 [公开状态页](docs/status-page.md) — 公开范围与泄露边界、目标公开方式、维护公告与配置项
- 🖥️ [主机资源监控](docs/host-metrics.md) — 采集口径、可空契约、安全保证、Docker 注意事项与容量估算
- 🤖 [Agent 开发说明](AGENTS.md) — 后续开发者与 Agent 必须遵守的项目约束和验证流程
