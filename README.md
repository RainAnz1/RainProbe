<div align="center">

# RainProbe

**简体中文** · [English](README.en.md)

**自托管的多协议服务器可用性、延迟与 SSL/TLS 证书实时监控面板**

[![CI](https://github.com/xiaoyu-rainy-studio/RainProbe/actions/workflows/ci.yml/badge.svg)](https://github.com/xiaoyu-rainy-studio/RainProbe/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22-339933?logo=node.js&logoColor=white)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)](tsconfig.json)
[![Docker Ready](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)](docker-compose.yml)

[核心特性](#-核心特性) · [架构概览](#-架构概览) · [快速部署](#-快速部署docker-compose) · [安全与告警配置](#-访问控制与告警配置) · [API 概览](#-api-概览) · [本地开发](#-本地开发) · [贡献指南](CONTRIBUTING.md)

</div>

---

**RainProbe**（原内部代号 `server-ssl`）是一款轻量、零外部强依赖、开箱即用的自托管基础设施探针与证书监控系统。单机默认基于 SQLite（WAL 模式）零配置启动，也可一键切换至 PostgreSQL 横向扩展；内置多通道独立去重与退避告警引擎，并随仓附带支持 Alertmanager / Grafana / Sentry 接入的独立飞书告警网关。

## ✨ 核心特性

- **🌐 多协议与 IPv4/IPv6 双栈探测**：支持 **TCPing / ICMP / HTTP(S)** 主动探测，原生兼容域名、IPv4 与纯 IPv6（裸地址或 `[IPv6]` 自动规范化）；支持在系统页动态调整全局探测周期（1–1440 分钟，默认 5 分钟），并可按目标独立配置超时、重试次数与连续成功恢复阈值。
- **🔍 精细化 HTTP 与故障归因**：支持显式指定 HTTP/HTTPS、请求路径、`GET`/`HEAD` 方法、期望状态码区间及自定义 `Host` 请求头（自动联动 TLS SNI 与证书域名校验）；精准区分 **DNS 解析、连接超时、连接拒绝、TLS 握手、HTTP 状态码与网络异常**。
- **🔐 深度 SSL/TLS 证书审计**：严格拆分「证书读取成功」与「证书完全有效」，逐项核验有效期、SAN 域名匹配、CA 信任链与自签名状态，记录 SHA-256 指纹及最多 10 层证书链摘要，并在到期前 **30 / 14 / 7 / 3 / 1 天** 分级预警。
- **🔔 企业级告警编排与多渠道投递**：
  - 内置 **Telegram Bot、SMTP 邮件、HMAC 签名 Webhook、飞书群自定义机器人** 四大直发渠道，飞书渠道支持在 Web 面板热更新配置与一键发送测试卡片。
  - 持续告警和升级通知**按渠道独立去重与退避重试**，间隔为 `1m → 5m → 15m → 1h → 6h`。恢复和测试通知只发送一次。
  - **静默窗口、维护期与持续故障升级**：支持跨午夜每日静默时段、一次性维护截止时间，以及按故障持续时长触发多级升级通知（`ALERT_ESCALATION_STEPS`）。
  - **结构化通知出口（Push + Pull）**：内置 `notification_outbox` 事件流，支持签名推送或游标拉取，方便外部自动化机器人二次消费。
- **📊 现代双主题监控面板与批量运维**：总览大盘 + 单目标详情页（24h / 7d / 30d 分桶延迟曲线、可用率、证书快照、事件时间线），支持零闪烁深色/浅色主题切换、多标签管理以及目标配置 JSON 批量导入/导出。
- **🛡️ 灵活的访问控制与运行可观测性**：公网部署支持 `ADMIN_TOKEN` + HMAC 签名 HttpOnly 会话、IP 登录限流、无中断令牌轮换与安全审计日志；受信任内网支持关闭登录开箱即用。`/system` 页面实时展示版本、数据库连接、Worker 心跳及各定时任务耗时与连续失败计数。

---

## 🏗️ 架构概览

```mermaid
flowchart LR
    subgraph Host["部署主机（Docker Compose / Node.js ≥ 22）"]
        Caddy["Caddy 2\n自动 HTTPS / 可选 Basic Auth"] --> Web["Next.js 16 Web & REST API\n(127.0.0.1:3000)"]
        Worker["独立 Worker 进程\n(node-cron 调度器)"]
        DB[("SQLite (WAL)\n或 PostgreSQL")]
        Web <--> DB
        Worker <--> DB
    end

    Worker -- "TCP / ICMP / HTTP / TLS (IPv4 & IPv6)" --> Targets["被监控服务器与站点"]
    Worker -- "独立去重 + 退避重试" --> Channels["Telegram / SMTP / 飞书卡片 / Webhook"]
    Worker -- "HMAC 签名 Webhook" --> Gateway["可选：services/feishu-gateway\n(支持 RainProbe / Grafana / Alertmanager / Sentry)"]
    Gateway --> FeishuGroup["多个飞书告警群"]
```

---

## 🚀 快速部署（Docker Compose）

> [!IMPORTANT]
> **公网部署安全必读**：`.env.example` 默认开启管理鉴权（`AUTH_ENABLED=true`）。首次部署在公网 VPS 时，请务必生成并填写强随机 `ADMIN_TOKEN`（若留空，管理面板锁定）。仅在家庭/企业内网或 VPN 环境下，才建议将 `AUTH_ENABLED` 设为 `false`。详见 [安全配置指南](docs/security.md)。

### 1. 标准 VPS 一键部署（含 Caddy 自动 HTTPS）

```bash
git clone https://github.com/xiaoyu-rainy-studio/RainProbe.git
cd RainProbe
cp .env.example .env

# 生成管理员令牌并按需编辑 .env（设置 ADMIN_TOKEN、DOMAIN 及告警渠道）
openssl rand -hex 32

# 构建并后台启动 Web + Worker + Caddy
GIT_COMMIT=$(git rev-parse --short HEAD) docker compose up -d --build
```

- **网络与端口**：Linux Compose 默认采用 `host` 网络模式以原生继承宿主机 IPv4/IPv6 双栈路由；`web` 仅绑定回环地址 `127.0.0.1:3000`，由 Caddy 统一对外提供 `80/443` 服务。
- **HTTPS 自动续期**：在 `.env` 中将 `DOMAIN` 设为你的解析域名（如 `probe.example.com`），Caddy 将自动申请并续期证书；保持默认 `:80` 则以纯 HTTP 运行。
- **数据持久化**：SQLite 数据库、面板飞书凭据与自定义探测周期均保存在 `./data` 目录，升级镜像时保持挂载不变即可平滑迁移。
- **纯 IPv6 探测前提**：监控纯 IPv6 目标要求宿主机自身具备可用 IPv6 路由（可通过 `curl -6 https://v6.ident.me` 自检）。

### 2. 离线镜像 / 局域网与 NAS 免构建部署

适用于不希望在目标机器上拉取源码编译（如 x86-64 NAS 或隔离内网主机）的场景：

1. 在 GitHub Actions 页面对 `main` 分支手动触发（`workflow_dispatch`）**CI** 工作流，下载构建产物 `rainprobe-linux-amd64`。
2. 在目标主机目录放置 [`docker-compose.yml`](docker-compose.yml)、[`deploy/compose.nas.yml`](deploy/compose.nas.yml) 与 `.env`，并在 `.env` 中配置：
   - `GIT_COMMIT`：构建产物对应 Commit 的前 12 位哈希
   - `NAS_BIND_IP`：本机局域网 IPv4 地址（严禁将直连端口直接映射至公网路由器）
   - `NAS_BIND_PORT`：监听端口（默认 `8765`）
   - `AUTH_ENABLED`：纯内网使用可按需设为 `false`

```bash
sha256sum -c rainprobe-linux-amd64.sha256
docker load -i rainprobe-linux-amd64.tar.gz
docker compose -p rainprobe -f docker-compose.yml -f deploy/compose.nas.yml up -d --no-build --pull never
```

---

## 🔔 访问控制与告警配置

### 添加监控目标

「主机」支持粘贴完整的 HTTP(S) 网址。点击「按网址填写」后，核对协议、端口、路径和查询参数再保存。请先移除敏感参数。粘贴 `example.com:8080` 或 `[2001:db8::1]:443` 时可单独拆分主机和端口，保留检测方式。

新建 HTTP 目标时，表单按实际协议推荐是否监控证书。新建 ICMP 目标时，表单默认不勾选证书监控。手动选择和已保存的开关优先。HTTP Host 与证书校验共用自定义域名，留空使用目标主机。ICMP 探测不使用端口，单独启用的证书检查仍使用配置的 TLS 端口。

### 面板可视化配置（飞书机器人 & 探测间隔）

- 进入「告警设置」填写飞书机器人 Webhook 和可选的签名密钥。保存后立即生效，可点击「发送测试通知」核对接收群。面板只显示脱敏状态，`DATA_DIR` 内的配置文件含完整凭据，权限为 `0600`。清除面板设置后会回退到环境变量里的机器人，接收群可能改变。
- 每日静默按部署时区 `TZ` 计算。一次性维护截止时间按北京时间填写和显示，接口仍使用 Unix 秒。
- **自定义探测频率**：进入「系统（`/system`）→ 探测设置」，可在 `1–1440` 分钟之间动态调整可用性探测周期。当轮探测失败立即触发不可用告警，重试后才连通则触发连接不稳定告警，连续无重试成功达到目标阈值后自动发送带故障总时长的【恢复】通知。

### 查看服务质量

HTTP(S) 探测返回预期范围外的状态码时，总览、事件页和最近探测会显示具体响应码和类别，例如 `HTTP 429 · 4xx`、`HTTP 502 · 5xx`。总览可按「HTTP 4xx」或「HTTP 5xx」筛选当前不可用的目标。若首次异常为 404、最新一轮返回 502，事件页会分别显示两次结果。

在目标详情的「主要失败原因」查看各类 HTTP 响应的次数，展开后可查每个状态码的次数及最近出现时间。每轮只统计最后一次尝试，重试后成功仍归入「重试后成功」。自定义期望范围也生效，例如只接受 204 时，返回 200 会列入 2xx 异常。重定向超限等没有明确响应码的异常只计入 HTTP 状态异常总数。

从告警定位目标时，可以在总览搜索 `api.example.com:443`、`[2001:db8::1]:443` 或自定义 Host。名称、主机和标签仍支持部分匹配，批量操作前请核对筛选结果。

总览可按近 24 小时首试成功率、可用率或平均延迟排序。例如，100 次探测都连通，但其中 15 次需要重试，可用率为 100%，首试成功率只有 85%。按首试成功率从低到高排列，能找到这类当前正常、近期却反复抖动的目标。

在目标详情的「服务质量」中查看最近 24 小时、7 天或 30 天的记录。分时条标出失败、重试后成功和无样本时段，支持鼠标、触屏和方向键。点击「定位最慢探测」可核对这轮探测的开始时间。展开主要失败原因可查看各类错误的次数及最近发生时间。切换「仅看当前探测对象」可排除旧地址、旧路径等历史样本。调整超时或重试次数不会切断历史。

- 可用率按部署机记录的探测轮次计算，包含写入历史的手动探测。没有采样的时间不计入分母，不能用这个比例推算实际停机时长或网络丢包率。旧版未记录重试的样本按重试 0 次处理。
- 中位数、平均、P95 和最慢延迟仅统计成功且有耗时的原始样本。P95 取从小到大排序后第 `ceil(0.95 × 样本数)` 个值。重试后成功只记录最后一次尝试的耗时。TCP 测建连，HTTP 测收到响应头的时间（含跳转），ICMP 测往返时间，建议同类目标之间比较。

### 核对证书

在总览选择「证书需关注」，可以找出已启用、开启 SSL 监控且证书检查异常或剩余天数不超过 30 天的目标。点击证书状态可直达详情。还在等待首次检查的目标不会列入此筛选。

TLS 连接失败时，详情保留本次错误，并单独列出当前配置下上次读到证书的时间、当时的状态、到期时间和签发者。前后两次读到的 SHA-256 指纹不同时，展开「证书技术详情」可对照。多台服务器可能返回不同证书，仅凭指纹变化无法确认所有节点都完成了续签。

### 判断监控状态

总览、目标详情和事件页每分钟刷新。进行中的连接事件分别显示首次异常和最新探测状态，已结束的事件保留当时的记录。浏览器标签页隐藏时暂停刷新，切回后若已到期就立即更新。后台探测照常执行。

总览直接显示异常原因，重试后才连通的目标标为「不稳定」。后续无需重试即连通时，面板显示「恢复确认中」和连续成功次数，直到事件关闭。详情页的「立即探测连通性」使用目标配置的 TCP、ICMP 或 HTTP(S) 探测。启用时会更新记录、事件和延迟趋势，停用时只显示本次结果。证书巡检单独调度。

超过三个探测周期没有新样本时，面板和公开页都显示「数据过期」，隐藏旧延迟。延迟图会在能确定超过三个当前探测周期的采样空档处断开。未采样的时间不计入可用率，也不会单独触发宕机或恢复告警。可在「系统 → 后台调度任务」（`/system#scheduler`）核对最近心跳和任务执行时间。停用目标会关闭其进行中的事件，不发送恢复通知。

修改主机或重新启用目标后，当前状态等待新一轮探测。修改 HTTP 路径只重置可用性，修改 TLS 端口或 Host 请求头也会安排证书首检。改名、换标签、调整告警规则均保留当前结果。旧配置的相关事件会结束，不发恢复通知。历史趋势和可用率仍按目标统计，包含修改前的样本。

### 公开服务状态

后台 `/system` 的「公开状态页」默认关闭。配置 `AUTH_ENABLED=true` 和管理员密码后登录，打开「自定义分组与节点」，为每个要展示的节点填写对外名称、勾选「对外公开」并保存。开启公开页后可分享 `/status`，已有的 `/show` 链接继续有效。关闭公开页时两个入口均返回 404。

筛选分组后，页首状态、最近探测时间和可用率概览只统计所选分组。鼠标悬停、触屏点击或用方向键切换近 30 天的日状态条，可查看当日可用率、平均延迟、P95 和按小时聚合的延迟趋势。关闭「显示延迟」后，公开页仅显示可用性。域名或 IP 仅在全局和对应节点的地址开关都开启时显示，两级地址开关默认关闭。停用或撤下的节点会从公开页隐去。

更换主机时，节点保留公开别名和分组，自动关闭该节点的地址展示。要公开新地址，请在系统页重新核对并勾选「显示域名 / IP」。

### 在飞书处理故障

群卡片展示故障诊断、处理建议、目标地址、北京时间与事件编号。升级会标明级别，恢复会给出持续时间及恢复依据。可选配置 `ALERT_PANEL_URL` 为群成员能访问的面板地址，卡片会提供「查看目标诊断」。面板开启鉴权时需登录。SSL 故障恢复后再次发生，即使在 10 天内也会作为新事件独立告警。

在「事件」页粘贴群卡片里的编号（如 `#123`），或点击目标详情、飞书投递记录中的事件号，即可[核对告警、升级、恢复及各渠道的投递结果](docs/alerts.md#按事件号查通知)。已移出最近 100 条结束事件的记录，在保留期内也能查到。

### 核心环境变量速查

| 变量名 | 默认值 | 说明 |
|---|---|---|
| `DATABASE_TYPE` | `sqlite` | 数据库引擎：`sqlite`（默认单机零配置）或 `postgres`（详见 [PostgreSQL 指南](docs/postgres.md)） |
| `DATABASE_URL` | 空 | `DATABASE_TYPE=postgres` 时的连接串 |
| `DATA_DIR` | `./data` | SQLite 数据与运行时配置文件目录 |
| `AUTH_ENABLED` | `.env.example` 为 `true` | 管理鉴权总开关；设为 `false` 时关闭登录，所有访问者均可执行管理操作（仅限内网） |
| `ADMIN_USERNAME` / `ADMIN_TOKEN` | `admin` / 空 | 管理员账号和密码，API 也接受令牌。启用鉴权但密码留空时锁定后台 |
| `ADMIN_TOKEN_PREVIOUS` | 空 | 无中断轮换令牌期间临时接受的旧令牌，切换完成后请立即清空 |
| `ADMIN_SESSION_DAYS` | `30` | 管理员签名会话有效天数（`1–30`） |
| `LOGIN_RATE_LIMIT_MAX` / `LOGIN_RATE_LIMIT_WINDOW_SECONDS` | `5` / `900` | 单来源 IP 登录失败限流阈值与时间窗口（秒） |
| `ALERT_TELEGRAM_BOT_TOKEN` / `ALERT_TELEGRAM_CHAT_ID` | 空 | Telegram Bot 告警配置 |
| `ALERT_SMTP_HOST` / `PORT` / `USER` / `PASS` / `FROM` / `TO` | 空（端口 `465`） | SMTP 邮件告警配置（465 端口自动启用 SSL） |
| `ALERT_WEBHOOK_URL` / `ALERT_WEBHOOK_SECRET` | 空 | 通用 Webhook 地址与可选 HMAC-SHA256 签名密钥 |
| `ALERT_FEISHU_WEBHOOK_URL` / `ALERT_FEISHU_SECRET` | 空 | 飞书群机器人环境变量回退配置（面板未保存设置时生效） |
| `ALERT_BOT_URL` / `ALERT_BOT_SECRET` | 空 | 外部通知机器人结构化事件推送地址与可选 HMAC 密钥 |
| `ALERT_BOT_PULL_TOKEN` | 空 | `GET /api/integrations/notifications` 独立拉取 Bearer 令牌（留空返回 `404`） |
| `ALERT_ESCALATION_STEPS` | `30,120,360` | 持续故障升级阶梯（分钟，严格递增，最多 5 级）。显式留空关闭默认升级，目标自定义阶梯仍生效 |
| `DOMAIN` / `TZ` | `:80` / `Asia/Shanghai` | Caddy 站点域名与容器时区 |

### 独立飞书告警网关（`services/feishu-gateway`）

仓库内置独立的轻量告警网关 [`services/feishu-gateway`](services/feishu-gateway/README.md)，当你需要将 **RainProbe、Prometheus Alertmanager、Grafana Alerting、Sentry** 等多套监控源按路由分发到不同飞书群、集中管控机器人密钥，或启用熔断保护与 Prometheus `/metrics` 指标时，可独立部署该网关。

---

## ⏱️ 后台调度任务

| 调度任务 | 运行周期 | 行为说明 |
|---|---|---|
| **可用性探测** | 默认每 5 分钟（系统页可调 `1–1440` 分钟） | 并发执行 TCP / ICMP / HTTP 探测；处理故障开启、连接不稳定、恢复判定与告警 |
| **SSL 证书检查** | 每 5 分钟检查缺少当前配置快照或有未恢复证书事件的目标，每日 `04:00` 全量巡检 | 最多并发 4 个目标，校验证书并按剩余天数分级告警 |
| **辅助可达性检查（实验）** | 每 30 分钟 | 检查 TCP 80/443、HTTP 80、HTTPS 443 和 ICMP。连续 3 轮均超时或不可达才触发「疑似被墙」告警。单点结果仅供参考，业务探测单独判断 |
| **持续故障升级与数据维护** | 随调度轮次及每小时定时清理 | 按阶梯发送未恢复故障升级通知；自动清理过期探测明细与历史日志 |

---

## 🔌 API 概览

**升级到数据库结构 v20 前请先备份。** SQLite 和 PostgreSQL 在启动时依次执行尚未应用的迁移。v19 为目标和检查记录增加版本列，存量样本保留并归入版本 0。v20 补齐旧库缺失的有效主标签关联，并扩展 PostgreSQL 的证书日期范围。修改日期列需要锁表，详见[升级说明](docs/postgres.md#升级到结构版本-20)。请同时更新 Web 与 Worker，避免旧进程继续写入旧版本结果。回退旧版程序时需同时恢复备份。无需新增环境变量。

- 事件追踪和证书对照复用已有数据，无需额外迁移或配置。后台页面 `/incidents?id=123` 按事件号查询。`GET /api/admin/alerts` 的投递记录新增 `incidentAvailable`，表示关联事件是否仍可打开。历史编号 `incidentId` 继续保留。
- `GET /api/targets/:id/ssl` 仍返回目标最近 90 条检查记录，可能包含旧配置。详情页只对照当前 SSL 配置下的记录。
- `GET /api/targets` 保留原有 `status` 和最后一次探测值。展示当前状态请读 `monitoringStatus`，恢复确认期间可用 `recoveryCount` 与 `target.recoveryThreshold` 显示进度，`lastErrorKind` 为最近一次探测的错误类别。
- 最近一轮因 HTTP 状态码异常失败时，`GET /api/targets` 返回的 `lastHttpStatus` 为实际响应码，其余情况为 `null`。判断当前故障时请同时检查 `monitoringStatus` 是否为 `down`。`GET /api/targets/:id/probes` 的 `quality.httpFailures` 按具体状态码返回 `status`、`count` 和 `lastAt`（Unix 秒）。这些轮次已包含在 `quality.failures` 的 `http_status` 中，无需重复相加。已有记录无需迁移。
- `GET /api/targets` 的每行新增 `quality24h`，包含总轮数 `total`、失败轮数 `failed`、重试后成功轮数 `retried`、首试成功率 `firstTryPct` 和平均延迟 `avgLatencyMs`。可用率仍读 `uptime24h`。
- `GET /api/targets/:id/probes?range=7d&scope=current` 返回当前探测版本 `probeRevision`、原有的 `uptime` 和 `series`，以及区间 `quality`。省略 `scope` 或传 `all` 时保留目标历史，传 `current` 只计当前版本，其他值返回 `400`。
- `quality` 在上述汇总字段之外还提供直接成功轮数 `direct`、延迟样本数 `latencySamples`、`p50Ms`、`p95Ms`、失败分类 `failures`（类别、次数、最近时间）、是否含旧配置 `hasEarlierSettings` 和分时统计 `periods`。每格从 `start` 开始，长度为 `periodSeconds`，包含 `total`、`retried` 和 `failed`。整个区间及各时段均返回 `maxLatencyMs` 和 `maxLatencyAt`（最慢探测的开始时间，并列时取最近一轮）。时间戳以 Unix 秒表示，百分比为 0–100，缺样时相关指标为 `null`。
- `GET /api/overview` 和 `GET /api/targets` 的 `summary.total` 仍含全部目标。按可用性统计时，`recovering`、`stale`、`disabled` 独立计数，不再重复计入 `up`、`down`、`degraded` 或 `pending`。这七项之和等于 `total`。证书和可达性统计排除已停用的监控。
- `GET /api/health` 在等待首次心跳、任务失败或逾期时返回 `status: "degraded"`（HTTP 200），心跳中断时返回 `"unhealthy"`（HTTP 503）。[PostgreSQL 启动迁移失败](docs/postgres.md#迁移失败)时，综合健康和就绪检查均返回 503，排除故障后需重启 Web 和 Worker。
- 新 SSL 告警去重键包含事件编号，接收端应按完整 `id` 去重，详见[兼容说明](docs/integrations.md#id-的去重语义)。
- `PATCH /api/targets/:id` 可附带读取配置时的 `target.settingsRevision` 作为请求体中的 `settingsRevision`。版本不再匹配时返回 `409`，保留最新设置。编辑页面会自动带上这个版本。
- 详情页调用 `POST /api/targets/:id/check` 和 `DELETE /api/targets/:id` 时会附带查询参数 `?settingsRevision=0`（使用页面读取到的实际版本）。版本过期返回 `409`，不发起探测或删除。旧客户端可省略此参数。
- 手动探测期间目标停用、探测对象、超时或重试配置发生变化时返回 `409`。对已停用目标主动发起的手动检查仅供诊断。
- `POST /api/targets/batch` 接受最多 200 个目标 ID，遇到非法 ID 整批拒绝。`enable` 的 `affected` 只统计本次重新启用的目标。`setTags` 覆盖原标签，最多 20 个，显式传入 `tagIds: []` 才清空。若目标或标签不存在，返回 `404` 且不更改其余关联。
- 总览批量启停只提交需要改变状态的目标。批量操作会附带 `settingsRevisions` 数组，与 `ids` 逐一对应。只要提交的目标中有一个已变更或被删除，整批返回 `409`。旧客户端仍可省略版本数组。
- 新增、编辑或导入目标时，`port` 可省略或填写 1–65535 的十进制整数。请使用完整的 IPv4 地址，去除前导零。HTTP 或证书监控使用的 `httpHostHeader` 接受主机名和可选端口，IPv6 请加方括号，不可填入完整网址。
- 对 `/api/tags/:id` 发起 `PATCH` 或 `DELETE` 时，可在 JSON 请求体中同时传入 `expectedName` 和 `expectedTargetCount`（原名称和关联目标数）。只传一项返回 `400`，名称或数量已变更时返回 `409` 和 `STALE_TAG`，不保存改动。关联对象互换但数量不变时不会触发冲突。旧客户端可同时省略两项，删除仍可不带请求体。
- 新增、编辑目标及批量 `setTags` 支持可选的 `expectedTagNames`，按顺序与不重复的 `tagIds` 逐项对应。格式不符返回 `400`。标签改名或删除返回 `409 STALE_TAG`，不写入本次变更。旧编辑页遇到 `409 STALE_TARGET` 时保留草稿，可另开最新编辑页对照。
- `PUT /api/admin/show` 保存节点时，面板提交 `expectedHost`、明确的 `published` 和原配置 `expectedDisplay`（`alias`、`published`、`showAddress`、`groupId`，首次配置传 `null`）。保存分组时一并提交原分组列表 `expectedGroups`。原值已变化时返回 `409`，防止旧页面恢复已撤下的节点或地址。旧客户端可省略这些校验字段。

### 迁移目标配置

总览优先导出勾选的目标，未勾选时导出筛选结果，未筛选时导出全部。文件含主机地址和 HTTP 配置，请妥善保管。**导入只新增目标，重复导入会产生副本。** 部分失败时，可按原文件序号核对原因，下载失败项 JSON，修正后只导入该文件。如果连接中断或返回 `503`，请先核对目标列表，避免重复新增。

- `GET /api/targets/export` 默认导出全部。指定 `?ids=1,3` 可导出最多 500 个目标。参数为空、格式错误或重复传参返回 `400`，指定的目标缺失返回 `409`。
- `POST /api/targets/import` 接受版本 1 的导出文件、仅含 `targets` 的对象或目标数组，每次 1–500 个。按名称关联标签，忽略来源实例的数字 ID，首个名称为主标签，去重后每个目标最多 20 个。每个目标与标签一起保存或回滚。
- 全部成功返回 `201`，有失败项返回 `207`。结果中 `created` 和 `failed` 分别表示成功和失败数，`results` 每项包含从 0 开始的 `index` 及新增的 `id` 或失败原因 `error`。页面从第 1 项开始编号。

### 接口列表

```text
# 健康检查与会话认证
GET    /api/health                              综合健康状态（数据库、Worker 心跳、任务状态）
GET    /api/health/live                         进程存活检查（Liveness）
GET    /api/health/ready                        服务就绪检查（Readiness，含数据库连通性）
GET    /api/auth/session                        查询当前会话角色与认证模式（脱敏）
POST   /api/auth/login                          管理员令牌登录（含 IP 失败限流）
DELETE /api/auth/login                          退出管理员会话

# 监控目标与标签（写操作需管理员授权）
GET    /api/overview                            全局状态汇总统计
GET    /api/targets                             获取全部目标列表（含最新状态、延迟与证书摘要）
POST   /api/targets                             新建监控目标
PATCH  /api/targets/:id                         编辑监控目标
DELETE /api/targets/:id                         删除监控目标
POST   /api/targets/:id/check                   立即触发单次探测
POST   /api/targets/batch                       批量启停、修改标签或批量删除目标
GET    /api/targets/export                      导出监控目标配置 JSON（需管理授权）
POST   /api/targets/import                      批量导入监控目标配置
GET    /api/targets/:id/probes?range=24h|7d|30d 获取服务质量、失败分类和分桶延迟趋势
GET    /api/targets/:id/ssl                     获取目标 SSL 证书检查历史
GET    /api/targets/:id/incidents               获取目标故障与恢复事件流
GET    /api/tags                                获取标签列表
POST   /api/tags                                新建标签
PATCH  /api/tags/:id                            重命名标签
DELETE /api/tags/:id                            删除标签（仅解除关联，不删除目标）

# 系统管理与外部集成
GET    /api/admin/probe-settings                读取可用性探测间隔（需管理授权）
PUT    /api/admin/probe-settings                更新可用性探测间隔（需管理授权）
PUT    /api/admin/show                          更新公开页开关、分组顺序或节点展示设置
GET    /api/admin/alerts?channel=feishu          查询飞书最近 100 条投递记录
GET    /api/admin/alerts                        查询告警渠道就绪状态与最近 100 条投递记录（需管理授权）
POST   /api/admin/alerts                        向指定渠道发送测试通知（需管理授权）
GET    /api/admin/alerts/feishu                 读取面板飞书配置脱敏状态（需管理授权）
PUT    /api/admin/alerts/feishu                 保存飞书 Webhook 与可选签名密钥（需管理授权）
DELETE /api/admin/alerts/feishu                 清除面板飞书配置并回退至环境变量（需管理授权）
GET    /api/admin/security-audit                查询最近安全审计记录（需管理授权）
GET    /api/integrations/notifications          外部机器人游标拉取结构化通知（独立 ALERT_BOT_PULL_TOKEN）
```

---

## 💻 本地开发

需要 **Node.js ≥ 22**（ICMP 探测依赖系统 `ping` 命令）：

```bash
npm ci
cp .env.example .env

npm run dev          # 启动 Next.js 开发服务器 (http://localhost:3000)
npm run worker       # 另开终端启动后台探测调度器

# 代码质量与测试验证
npm run typecheck
npm run lint
npm test
npm run build
```

> [!TIP]
> **主题开发提示**：项目深浅双主题基于 `src/app/globals.css` 中的 RGB 分量 CSS 变量驱动（`tailwind.config.ts` 将 `zinc/emerald/red/amber/sky` 映射至变量）。编写组件时直接使用标准类名（如 `bg-zinc-900`），**请勿使用硬编码十六进制色值或 `dark:` 前缀**。详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

---

## 📚 进阶文档

- 🔐 [访问控制、登录限流与令牌轮换](docs/security.md)
- 🔔 [告警渠道、静默维护、升级阶梯与 Webhook 签名](docs/alerts.md)
- 🤝 [外部通知机器人结构化契约（Push & Pull）](docs/integrations.md)
- 🐘 [PostgreSQL 可选后端与数据迁移指南](docs/postgres.md)
- 📨 [飞书多源告警网关独立服务说明](services/feishu-gateway/README.md)
- 🧭 [路线图](docs/roadmap.md) · 📋 [架构与早期开发记录](docs/development-plan.md)
- 🛡️ [安全漏洞私密披露策略](SECURITY.md) · 🤝 [贡献指南](CONTRIBUTING.md) · 📜 [行为准则](CODE_OF_CONDUCT.md)

---

## 🤝 参与贡献与许可协议

非常欢迎提交 Issue 与 Pull Request！参与前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [SECURITY.md](SECURITY.md)。

本项目基于 [MIT License](LICENSE) 开源发布。
