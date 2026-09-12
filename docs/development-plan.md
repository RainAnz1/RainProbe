# server-ssl 开发计划（V1）

> 状态：**待评审** — 评审通过后按里程碑开始开发
> 版本：V1 规划 · 2026-09-13

---

## 一、项目定位

一个自托管的「服务器可用性 + SSL 证书」监控探针网站，核心能力：

1. **延迟监控**：每 5 分钟对目标服务器做一次探测（TCPing / ICMP / HTTP），记录延迟与可用率
2. **SSL 证书监控**：自动跟踪证书有效期，临期告警
3. **被墙检测（GFW）**：判断服务器是否被墙（V1 启发式判定，V1.5 多探测点确认）
4. **三网路由/延迟**：电信 / 联通 / 移动三网视角的 ping 与 traceroute（V1 依赖第三方接口，V2 自建探针节点）
5. **健康状态**：统一状态面板 + 事件历史 + 告警通知

部署形态：一个网站（Dashboard），部署在自己的 VPS 上，浏览器直接访问。

## 二、V1 功能范围（MVP）

| # | 功能 | 说明 |
|---|------|------|
| 1 | 监控目标管理 | 添加 / 编辑 / 删除 / 分组（域名或 IP:端口），支持启停 |
| 2 | 定时延迟探测 | 每 5 分钟 TCPing（可选 ICMP / HTTP），超时 3s，失败重试与判定阈值 |
| 3 | 延迟图表与可用率 | 24h / 7d / 30d 延迟曲线、uptime 百分比 |
| 4 | SSL 证书监控 | 每日拉取证书，记录签发者 / 有效期 / SAN；到期前 30 / 14 / 7 / 3 / 1 天分级告警 |
| 5 | 状态判定与事件 | 正常 / 异常 / 恢复自动判定，生成事件流（incidents） |
| 6 | 告警通知 | Telegram Bot + 邮件（SMTP）+ 通用 Webhook（可接 Server酱 / 钉钉 / 企微） |
| 7 | Dashboard | 总览页 + 单目标详情页 |
| 8 | 被墙检测（实验） | 启发式：ICMP + TCP(80/443) + HTTP 连续多次全部不可达 → 标记「疑似被墙」 |
| 9 | 三网延迟（实验） | 通过第三方国内探测接口获取三网 ping 值（接口不稳定，标注为参考数据） |

**V1.5（下一轮迭代候选）**

- 三网 traceroute（第三方 looking glass）
- 多探测节点架构（Agent 上报，国内节点对比确认被墙）
- 告警规则细化（静默期、升级策略、告警渠道 UI 配置）

**V2（远期）**

- 被监控服务器部署 Agent：CPU / 内存 / 磁盘 / 网络 / 负载（类似哪吒监控）
- 对外公开的 Status Page
- 多用户与权限

**V1 明确不做**：Agent 资源监控、多用户、公开状态页、告警渠道的 UI 配置（V1 用环境变量配置）。

## 三、技术栈

| 层 | 选型 | 理由 |
|---|---|---|
| 框架 | **Next.js（App Router）+ TypeScript** | 前后端一体一个仓库，API Route + 页面同构，部署简单 |
| UI | **Tailwind CSS + shadcn/ui** | 快速搭出干净的监控面板，暗色主题友好 |
| 图表 | **Recharts** | 时间序列够用，React 集成自然（数据密集可换 ECharts） |
| 数据库 | **SQLite（better-sqlite3）+ Drizzle ORM** | 单文件零运维，量级足够（几十目标 × 288 点/天）；Drizzle 便于日后迁 Postgres |
| 定时任务 | **独立 worker 进程 + node-cron** | 探测与 Web 进程分离，互不影响；部署在 VPS 而非 Serverless 平台（ICMP/长连接受限） |
| 探测实现 | Node 原生 `net` / `tls` / `http` + ICMP（需 root 或 CAP_NET_RAW） | V1 无需引入外部探测服务；ICMP 作为可选能力 |
| 告警 | Telegram Bot API + nodemailer + 通用 Webhook | 三渠道覆盖常用场景 |
| 部署 | **Docker Compose**（web + worker 同镜像两个服务）+ Caddy 反代 HTTPS | 单 VPS 一键起，证书自动续期 |
| 认证 | V1 不做登录（Basic Auth 由 Caddy 层提供） | 单人使用先省复杂度，V2 再加用户体系 |

### 仓库结构（单体仓库，单 package.json）

```
server-ssl/
├─ src/
│  ├─ app/                  # Next.js 页面与 API
│  │  ├─ page.tsx           # Dashboard 总览
│  │  ├─ targets/[id]/      # 目标详情
│  │  └─ api/               # REST API
│  ├─ lib/
│  │  ├─ db/                # Drizzle schema + 迁移
│  │  ├─ probes/            # tcping / icmp / http / ssl / gfw 探测器
│  │  ├─ alerts/            # 告警渠道与规则
│  │  └─ stats/             # 可用率 / 数据聚合
│  └─ components/           # UI 组件
├─ worker/                  # 独立进程入口（node-cron 调度所有探测任务）
├─ data/                    # SQLite 文件（gitignore）
├─ docker-compose.yml
└─ docs/
```

## 四、数据模型（核心表）

| 表 | 字段要点 |
|---|---|
| `targets` | name, host, port, type(domain/ip), group, enabled, ssl_monitor, created_at |
| `probe_results` | target_id, ts, method(tcp/icmp/http), ok, latency_ms, error |
| `ssl_checks` | target_id, ts, issuer, subject, not_before, not_after, days_left |
| `incidents` | target_id, started_at, resolved_at, kind(down/ssl/gfw), summary |
| `gfw_checks` | target_id, ts, verdict(unknown/ok/suspected_blocked), evidence |
| `route_checks` | target_id, ts, isp(电信/联通/移动), method(ping/traceroute), result_json |

**数据保留策略**：5 分钟原始探测数据保留 30 天，聚合成小时均值保留 1 年。

## 五、API 设计（REST）

```
GET    /api/targets                              列表（含最新状态/延迟/证书摘要）
POST   /api/targets                              新建
PATCH  /api/targets/:id                          编辑
DELETE /api/targets/:id                          删除
POST   /api/targets/:id/check                    立即触发一次探测
GET    /api/targets/:id/probes?range=24h|7d|30d  延迟序列
GET    /api/targets/:id/ssl                      证书历史
GET    /api/targets/:id/incidents                事件列表
GET    /api/targets/:id/routes                   三网记录
GET    /api/overview                             总览统计
```

## 六、探测与调度设计

| 任务 | 周期 | 实现方式 |
|---|---|---|
| 延迟探测 | 每 5 分钟（目标间错峰） | TCPing 优先，ICMP/HTTP 可选 |
| SSL 检查 | 每日一次 | Node `tls.connect` 读取 peer certificate |
| 被墙启发式检测 | 每 30 分钟 | ICMP + TCP(80/443) + HTTP 连续 3 次全失败 → 「疑似被墙」 |
| 三网 ping | 每 6 小时 | 第三方接口，失败静默跳过不影响主流程 |
| 数据聚合与清理 | 每小时 | 原始数据 → 小时聚合，清理过期数据 |

**告警规则（V1 简化版）**

- 宕机：连续 3 次探测失败 → 触发告警，恢复后发恢复通知
- 证书：剩余天数 ∈ {30, 14, 7, 3, 1} 时告警
- 静默：同一事件 1 小时内不重复通知

## 七、页面设计

1. **`/` 总览**：状态卡片（正常 N / 异常 N / 证书临期 N）+ 目标表格（状态灯、当前延迟、24h uptime、证书剩余天数），暗色主题优先
2. **`/targets/[id]` 详情**：延迟曲线（24h/7d/30d 切换）、可用率、SSL 证书卡片、事件时间线、被墙检测状态、三网数据（实验）
3. **`/targets/new`**：添加监控表单（host、端口、分组、是否监控 SSL）

## 八、开发里程碑

| 阶段 | 内容 | 交付物 |
|---|---|---|
| M0 | 仓库初始化 + 本计划 | 本文档 ✅ |
| M1 | 项目脚手架 + DB schema + 目标管理 | 可增删改查监控目标的页面与 API |
| M2 | 探测 worker + 延迟入库 + 延迟图表 | 每 5 分钟探测跑通，详情页出延迟曲线 |
| M3 | SSL 证书监控 + 告警渠道 | 证书临期自动通知（TG/邮件/Webhook） |
| M4 | 状态判定 + 事件流 + 总览 Dashboard | 宕机/恢复事件、uptime 统计、总览页 |
| M5 | 被墙启发式检测 + 三网延迟（实验） | GFW 标记展示 + 三网 ping 数据 |
| M6 | Docker 部署 + 文档 + 基础测试 | compose 一键部署到 VPS |

每个里程碑独立可运行、独立提交。**M2 结束后先给你试用**，确认方向没问题再继续 M3–M6。

## 九、风险与待定问题（评审时请确认）

1. **部署位置**：建议部署在**海外 VPS**。若部署在国内，探测视角反转，「被墙检测」的逻辑需要重新设计。
2. **被墙检测准确性**：单探测点只能给「疑似被墙」，无法区分「被墙」和「服务器宕机」；要确认必须依赖国内探测点。V1 先上启发式版本、V1.5 再自建国内节点，是否接受？
3. **第三方三网接口**：itdog / chinaz 类接口非官方、随时可能失效，仅作实验性展示，可接受吗？
4. **告警渠道**：V1 先做 Telegram + 邮件 + 通用 Webhook 三个，够吗？Server酱 / 钉钉 / 企微 哪个需要优先？
5. **数据库**：SQLite 是否 OK？（数据量小、单机部署，我认为是最优解；如有 Postgres 偏好请提出）
6. **仓库名**：当前仓库名为 `server-ssl`，是否需要改成更贴切的名字（如 `server-probe`）？
7. **ICMP 权限**：容器内 ICMP 探测需要额外权限（CAP_NET_RAW）；V1 默认只用 TCPing，ICMP 作为可选开关。
