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
  - **独立去重与指数退避重试**：单渠道故障按 `1m → 5m → 15m → 1h → 6h` 自动重试，绝不因其他渠道成功而漏报。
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

### 面板可视化配置（飞书机器人 & 探测间隔）

- **飞书直发卡片**：进入面板「告警设置（`/alerts`）」，粘贴飞书群自定义机器人 Webhook URL（可选填写签名校验密钥），保存后点击「发送测试通知」即可即时生效（面板配置优先级高于环境变量，并以 `0600` 权限脱敏持久化于 `DATA_DIR`）。
- **自定义探测频率**：进入「系统（`/system`）→ 探测设置」，可在 `1–1440` 分钟之间动态调整可用性探测周期。当轮探测失败立即触发不可用告警，重试后才连通则触发连接不稳定告警，连续无重试成功达到目标阈值后自动发送带故障总时长的【恢复】通知。

### 公开服务状态

后台 `/system` 的「公开状态页」默认关闭。配置 `AUTH_ENABLED=true` 和管理员密码后登录，打开「自定义分组与节点」，为每个要展示的节点填写对外名称、勾选「对外公开」并保存。开启公开页后可分享 `/status`，已有的 `/show` 链接继续有效。关闭公开页时两个入口均返回 404。

公开服务可按自定义标签筛选和折叠。鼠标悬停、触屏点击或用方向键切换近 30 天的日状态条，可查看当日可用率、平均延迟、P95 和 按小时聚合的 24 小时延迟趋势。全局关闭「显示延迟」后，公开页仅显示可用性。域名或 IP 仅在全局和对应节点的地址开关都开启时显示，两级地址开关默认关闭。停用或撤下的节点会从公开页隐去。

### 在飞书处理故障

群卡片展示故障诊断、处理建议、目标地址、北京时间与事件编号。升级会标明级别，恢复会给出持续时间及恢复依据。可选配置 `ALERT_PANEL_URL` 为群成员能访问的面板地址，卡片会提供「查看目标诊断」；面板开启鉴权时需登录。`/alerts` 可测试渠道并查看最近投递结果。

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
| `ALERT_ESCALATION_STEPS` | `30,120,360` | 持续故障升级通知阶梯（分钟，严格递增，最多 5 级；显式留空则全局关闭） |
| `DOMAIN` / `TZ` | `:80` / `Asia/Shanghai` | Caddy 站点域名与容器时区 |

### 独立飞书告警网关（`services/feishu-gateway`）

仓库内置独立的轻量告警网关 [`services/feishu-gateway`](services/feishu-gateway/README.md)，当你需要将 **RainProbe、Prometheus Alertmanager、Grafana Alerting、Sentry** 等多套监控源按路由分发到不同飞书群、集中管控机器人密钥，或启用熔断保护与 Prometheus `/metrics` 指标时，可独立部署该网关。

---

## ⏱️ 后台调度任务

| 调度任务 | 运行周期 | 行为说明 |
|---|---|---|
| **可用性探测** | 默认每 5 分钟（系统页可调 `1–1440` 分钟） | 并发执行 TCP / ICMP / HTTP 探测；处理故障开启、连接不稳定、恢复判定与告警 |
| **SSL 证书检查** | 每 5 分钟首检新目标及复查未恢复证书告警；每日 `04:00` 全量巡检 | 校验有效期、SAN 域名、信任链与自签名状态，按到期天数档位告警 |
| **被墙启发式检测（实验）** | 每 30 分钟 | 组合检测 TCP 80/443 + HTTP + ICMP，连续 3 次全超时标记「疑似被墙」（单节点视角仅供参考） |
| **持续故障升级与数据维护** | 随调度轮次及每小时定时清理 | 按阶梯发送未恢复故障升级通知；自动清理过期探测明细与历史日志 |

---

## 🔌 API 概览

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
GET    /api/targets/:id/probes?range=24h|7d|30d 获取分桶延迟时间序列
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
