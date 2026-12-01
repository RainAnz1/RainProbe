# RainProbe（原 server-ssl）开发计划与 V1 历史记录

当前支持的功能以 [README](../README.md) 为准。以下保留早期计划和交付历史档案。

> 状态：**已评审通过，V1 开发完成** — 里程碑 M0–M6 全部交付
> 版本：V1 · 2026-09-13
> 后续版本：见 [后续开发路线图](roadmap.md)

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

**数据保留策略**：5 分钟原始探测数据保留 30 天（小时级聚合表待 1 年跨度视图需求出现时再引入，见实施记录 7）。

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
| M1 | 项目脚手架 + DB schema + 目标管理 | 可增删改查目标的页面/API ✅ |
| M2 | 探测 worker + 延迟入库 + 延迟图表 | 每 5 分钟探测跑通，详情页出延迟曲线 ✅ |
| M3 | SSL 监控 + 告警渠道 | 证书临期自动通知（TG/邮件/Webhook）✅ |
| M4 | 状态判定 + 事件 + 总览 Dashboard | down/恢复事件、uptime 统计、总览页 ✅ |
| M5 | 被墙启发式 + 亚太参考节点(实验) | GFW 标记 + 亚太节点延迟展示 ✅ |
| M6 | Docker 部署 + 文档 + 测试 | compose 一键部署到 VPS ✅ |

每个里程碑独立提交，由 GitHub Actions 验证（typecheck / lint / test / worker 冒烟 / next build / Docker 构建）。

## 九、风险与待定问题（评审时确认）

1. **部署位置**：建议部署在**海外 VPS**。若部署在国内，探测视角反转，「被墙检测」的逻辑需要重新设计。
2. **被墙检测准确性**：单探测点只能给「疑似被墙」，无法区分「被墙」和「服务器宕机」；要确认必须依赖国内探测点。V1 先上启发式版本、V1.5 再自建国内节点，是否接受？
3. **第三方三网接口**：itdog / chinaz 类接口非官方、随时可能失效，仅作实验性展示，可接受吗？
4. **告警渠道**：V1 先做 Telegram + 邮件 + 通用 Webhook 三个，够吗？Server酱 / 钉钉 / 企微 哪个需要优先？
5. **数据库**：SQLite 是否 OK？（数据量小、单机部署，我认为是最优解；如有 Postgres 偏好请提出）
6. **仓库名**：当前仓库名为 `server-ssl`，是否需要改成更贴切的名字（如 `server-probe`）？
7. **ICMP 权限**：容器内 ICMP 探测需要额外权限（CAP_NET_RAW）；V1 默认只用 TCPing，ICMP 作为可选开关。

## 十、实施记录（2026-09-13，V1 交付）

与计划的差异与实现要点（含代码评审后的修正）：

1. **框架版本**：采用 Next.js 16（App Router、Turbopack）+ React 19.3 + TypeScript 5.9（刻意避开 TS 7 新编译器与 Tailwind 4，降低一次性交付风险）；ESLint 9 + eslint-config-next 原生 flat config（ESLint 10 与 eslint-plugin-react 7 存在兼容问题）。
2. **数据库**：SQLite + better-sqlite3 13 + Drizzle ORM 0.45；迁移为手写幂等 SQL（`CREATE TABLE IF NOT EXISTS`），运行时自动执行，不依赖 drizzle-kit。`incidents` 表带偏唯一索引 `(target_id, kind) WHERE resolved_at IS NULL`，结构上杜绝同一事件重复开启。
3. **依赖安全**：nodemailer 10 与 node-cron 4（均自带 TS 类型），`npm audit` 0 漏洞；所有 cron 任务启用 `noOverlap` 防止周期重叠。
4. **三网数据（与计划的重大偏差）**：实测 check-host.net **没有任何中国大陆节点**（56 个节点中最近为香港/新加坡/东京），故 V1 实现为「亚太参考节点延迟」：通过 API 显式选择亚太观察点 ping 目标，UI 明确标注「第三方参考 · 非大陆视角」。真实三网运营商 ping/traceroute 需 V1.5 自建国内探针节点后才有。
5. **告警语义**：宕机/被墙事件的告警去重键绑定事件 id——事件存续期内若所有渠道发送失败会每轮自动重试，一旦成功 30 天内不重复；证书按分级桶 10 天一次。发送日志记录于 `alerts_log`。
6. **写入模型**：web 进程（目标 CRUD + 立即检测）与 worker 进程（定时探测）都会写 SQLite，通过 WAL + busy_timeout 支持双写；V1.5 可改为队列式由 worker 独占写入。
7. **数据保留**：探测原始数据 30 天、事件 90 天（未恢复事件保留）、GFW/节点记录 180 天、SSL 快照 1 年、告警日志 90 天；原计划的「小时聚合表」在 V1 无消费场景（图表范围 ≤ 30 天），已移除，待 1 年跨度视图需求出现时再引入。
8. **访问控制**：V1 无登录（计划即如此），提供两层可选防护：Caddy Basic Auth（部署层）+ `ADMIN_TOKEN` 变更类 API 令牌（应用层，设置后增删改与立即检测需 Bearer 头）。
9. **其他实现说明**：ICMP 通过系统 `ping` 命令实现（镜像内置 iputils-ping）；「错峰探测」简化为并发 8 的单轮探测；单次探测无重试，以「连续 3 次失败」作为宕机判定；测试覆盖纯函数（被墙分类、ICMP 解析、分桶聚合、校验器、格式化）+ 内存 SQLite 的事件状态机与清理策略。
10. **CI**：typecheck → lint → test → worker 冒烟（timeout 结束）→ next build → Docker 镜像构建，全部通过后合入。

## 十一、V1.1 实施记录（2026-09-14）

1. **HTTP 精细探测**：目标支持显式 HTTP/HTTPS、路径、GET/HEAD、期望状态码、Host 请求头、超时、重试和连续成功恢复阈值；错误按 DNS、超时、拒绝连接、TLS、HTTP 状态、网络与未知分类落库。
2. **SSL 正确性**：`ssl_checks.valid` 改为“证书完全通过验证”，新增 `retrieved` 区分是否成功读取证书，并分别记录日期状态、域名匹配、信任链、自签名、SAN、SHA-256 指纹和最多 10 层证书链摘要。
3. **虚拟主机证书**：HTTP 目标配置 Host 请求头时，该主机名同时用于 TLS SNI 与证书域名校验，连接地址仍使用目标 host。
4. **兼容升级**：旧目标和历史 SSL 快照由幂等迁移补列；历史 `valid` 只映射为“曾成功读取”，状态保留为 unknown，避免将未做完整校验的旧数据误标为有效。
5. **IPv6 双栈**：Linux Compose 的 Web、worker 与 Caddy 使用 host 网络，继承宿主机 IPv6 地址、路由和 DNS；Web 仅监听 `127.0.0.1:3000`，避免绕过 Caddy。目标支持裸 IPv6 与 `[IPv6]` 输入，HTTP/GFW URL 会正确添加方括号。

## 十二、V1.2 实施记录（2026-09-14）

1. **一致性备份**：使用 better-sqlite3 在线备份 API 创建快照，落盘前执行完整性、外键、结构版本与关键表校验；worker 首次启动确保至少一份备份，之后默认每日 03:00 执行并保留 14 份。
2. **管理与恢复**：`/backups` 支持创建、校验和鉴权下载；离线恢复 CLI 强制显式确认，恢复前自动生成当前库快照，暂存或最终校验失败会回滚原数据库。
3. **版本化迁移**：新增 `schema_migrations`，迁移按版本顺序在 `BEGIN IMMEDIATE` 事务中执行；无版本表的 V1/V1.1 数据库会幂等补齐并登记版本，高于应用版本的数据库拒绝降级启动。
4. **标签管理**：新增独立 `tags` 表和顶部管理页面，目标表通过 `tag_id` 关联一个标签；旧 `group_name` 自动迁移并作为兼容字段同步维护，删除标签仅解除关联，不删除目标。
5. **运行可观测性**：新增 `/system` 展示应用版本、提交、SQLite/备份/磁盘大小和所有 worker 任务状态；`job_statuses` 持久化最近成功、失败、耗时、错误与连续失败。健康检查拆为 `/api/health/live`、`/api/health/ready` 和综合 `/api/health`，Compose 对三个服务启用日志轮转。

## 十三、V1.3 实施记录（2026-09-15）

1. **安全默认值**：匿名访问仅能读取；所有目标、标签和备份变更默认需要管理员权限，未配置令牌时不再隐式放行。
2. **会话与轮换**：登录 Cookie 改为 HMAC 签名会话，不保存原始管理员令牌；支持 `ADMIN_TOKEN_PREVIOUS` 短期过渡，移除旧令牌后其会话同步失效。
3. **防暴力登录**：按 Caddy 转发的来源 IP 对失败登录持久化计数，默认 15 分钟 5 次，超限返回 429 与 `Retry-After`。
4. **安全审计**：记录登录、退出、限流和管理拒绝事件，不记录令牌、Cookie 或请求体；`/security` 向管理员展示最近记录，180 天后自动清理。
5. **告警可观测性**：`/alerts` 展示三类渠道配置状态，支持管理员发送测试通知，并展示发送结果、失败原因、尝试次数和最早重试时间。
6. **渠道级可靠性**：去重和退避改为按渠道独立执行；一个渠道成功不会遮蔽其他渠道失败。失败退避上限为 6 小时，后续任务运行时自动重试。
7. **Webhook 签名**：可选 `ALERT_WEBHOOK_SECRET` 使用 HMAC-SHA256 对时间戳和原始 JSON 请求体签名，接收端可验证来源及防止内容被篡改。
8. **每目标告警规则**：目标可独立启停告警以及宕机、SSL、被墙辅助三种通知；旧目标迁移后保持全部开启，避免升级改变既有行为。
9. **静默与维护**：支持按部署时区计算、可跨午夜的每日静默，以及带自动到期的一次性维护窗口。抑制期间继续探测和生成事件，持续故障在窗口结束后恢复发送。

## 十四、下一阶段接手计划（2026-09-15）

### 1. 原生飞书机器人告警（下一项）

目标是接入“飞书群自定义机器人”，不要求创建飞书企业自建应用，也不改变现有通用 Webhook
的请求契约。第一版按以下边界实现：

1. **配置与安全**：在 `.env.example` 和部署文档增加 `ALERT_FEISHU_WEBHOOK_URL` 与可选
   `ALERT_FEISHU_SECRET`。Webhook 地址本身包含凭据，必须与签名密钥同等保密；渠道状态 API
   只能返回是否已配置、是否可用和是否启用签名，不能返回地址或密钥。
2. **渠道接口**：将 `feishu` 加入 `AlertChannel`/`ALERT_CHANNELS`，实现独立的
   `sendFeishu(title, body)` 发送器。请求使用飞书群自定义机器人 Webhook，配置密钥时严格按照
   [飞书开放平台自定义机器人指南](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot)
   当前规范生成时间戳和签名；首版使用结构清晰的消息卡片展示标题、正文和告警时间。
3. **成功判定**：设置 10 秒请求超时；除检查 HTTP 状态外，还必须解析飞书 JSON 业务响应。
   HTTP 200 但业务码非成功、响应不是合法 JSON、超时或网络异常均视为发送失败，并保存可展示但
   不含敏感信息的错误摘要。
4. **复用可靠性机制**：飞书必须像 Telegram、邮件和通用 Webhook 一样拥有独立去重键、尝试次数、
   失败退避和 `alerts_log` 记录；一个渠道成功不能遮蔽飞书失败，飞书成功也不能遮蔽其他渠道失败。
5. **管理页面与测试接口**：`/alerts` 自动展示飞书配置状态、签名状态、最近发送记录及“发送测试”
   按钮；继续复用 `POST /api/admin/alerts` 的 `{ "channel": "feishu" }` 请求，且必须经过
   `isAuthorizedMutation`。
6. **自动化测试**：本地模拟飞书服务，覆盖无签名成功、有签名成功、签名格式、HTTP 错误、
   HTTP 200 但业务码失败、非法 JSON、超时/网络失败、独立去重和退避；测试不得访问真实飞书服务。
7. **文档与验收**：更新 README、`docs/alerts.md`、环境变量说明和路线图。验收时在用户提供真实
   机器人地址与密钥后，从 `/alerts` 发送测试消息，再触发一个测试目标告警，确认消息、日志和重试
   状态正确；验收结束删除测试目标，但不删除用户的机器人配置。

暂不在这一项实现：飞书应用机器人 App ID/App Secret、私聊用户、读取消息、交互回调、群管理，
以及在网页中保存或回显机器人密钥。完成原生飞书渠道后，再按 `docs/roadmap.md` 实现持续故障升级策略。

### 2. 飞书渠道实施记录（2026-09-15）

1. **渠道接入**：`feishu` 加入 `ALERT_CHANNELS`，实现独立 `sendFeishu(title, body)` 发送器。
   请求使用飞书消息卡片（`msg_type: "interactive"`），包含红色标题栏、告警正文和时间标注。
2. **签名规范**：严格按飞书开放平台当前规范实现：以 `timestamp + "\n" + secret` 作为
   HMAC-SHA256 密钥，对空字符串签名后 Base64 编码；`timestamp` 和 `sign` 放在请求 JSON 中。
3. **成功判定**：10 秒超时；HTTP 状态码、飞书 JSON 业务码（`code` 和兼容的 `StatusCode`）
   均参与判定。HTTP 200 但业务码非 0、非法 JSON、超时和网络错误均视为失败。
4. **安全**：错误信息中 URL 被替换为 `[REDACTED]`，密钥不出现在日志、API 或数据库中。
   渠道状态 API 仅返回是否已配置、是否可用和是否启用签名。
5. **可靠性**：复用现有 `alerts_log`、独立去重、失败退避和重试机制。
6. **管理页面**：`/alerts` 自动显示飞书配置状态和签名状态；测试按钮复用
   `POST /api/admin/alerts { "channel": "feishu" }`。
7. **测试**：12 项飞书专项测试覆盖未签名成功、签名格式验证、HTTP 错误、业务码失败、
   非法 JSON、网络失败、独立去重、失败退避及到期重试、敏感信息不泄露、管理员测试权限、
   消息卡片结构和 StatusCode 兼容格式。
8. **无数据库迁移**：`alerts_log.channel` 为纯文本列，存储 `"feishu"` 无需结构变更。
