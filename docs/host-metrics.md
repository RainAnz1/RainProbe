# 主机资源监控（host metrics）

现有的延迟探测只能从**外部**看一个目标通不通。主机资源监控补的是另一半：机器**内部**为什么慢、
还能撑多久——磁盘写满、内存耗尽、负载飙高这类故障，靠外部探测只能等服务真正挂掉才发现。

本轮范围是**采集 + 存储 + 展示 + 阈值告警**。

## 数据来源与部署形态

| 节点 | 采集者 | 配置 |
|---|---|---|
| `__local__`（内置） | worker 进程每分钟采集一次 | **零配置**，装好就有数据 |
| 远程探测节点 | Agent 每 60 秒上报一次 | Agent 默认开启，见 `AGENT_HOST_METRICS` |

采集器只用 Node 内置模块（`node:fs/promises` / `node:os`），不引入任何依赖，也不执行任何外部命令。

数据在 `/nodes` 列表显示一行摘要（CPU / 内存 / 磁盘 / 负载），完整明细在 `/nodes/<节点 ID>` 详情页。

## 采集口径

Linux 上的字段全部来自 procfs 和 `statfs()`：

| 指标 | 来源 | 算法 |
|---|---|---|
| `cpuPct` / `cpuIowaitPct` | `/proc/stat` 首行 | `idleAll = idle + iowait`；`100 × (1 − Δidle_all / Δtotal)`，钳制到 `[0,100]` |
| `cpuCount` | `os.cpus().length` | 跨平台 |
| `load1/5/15`、`procsRunning` | `/proc/loadavg` | 第 4 字段是 `运行中/总数` |
| 内存 / swap | `/proc/meminfo` | `MemTotal` / `MemAvailable` / `SwapTotal` / `SwapFree`，kB × 1024；老内核缺 `MemAvailable` 时回退 `MemFree + Buffers + Cached` |
| `disks` | `/proc/self/mounts` + `fs.promises.statfs()` | 真实文件系统白名单（ext*/xfs/btrfs/zfs/vfat…），去重，最多 8 个挂载点；用 `df` 口径 `used / (used + free)`，保留块不计入可用 |
| 网络 | `/proc/net/dev` | 每网卡 `rx_bytes` / `tx_bytes` 差分；跳过前缀 `lo`、`veth`、`br-`、`docker`、`virbr`、`tap`、`tun`、`kube` |
| `topProcesses` | `readdir(/proc)` → `<pid>/comm` + `<pid>/stat` | 名字**只取 `comm`**；`cpuPct = 100 × Δjiffies / (USER_HZ × 经过秒数)`；扫描上限 2048 个 PID |

### 平台能力矩阵

`sample()` **永不抛异常**：每个读取器都包了一层容错，读不到就是 `null`。

| 平台 | CPU% | 负载 | 内存 | 磁盘 | 网络 | 进程 | 运行时长 |
|---|---|---|---|---|---|---|---|
| Linux | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| macOS / BSD | ❌ | ✅ | 部分 | ✅ | ❌ | ❌ | ✅ |
| Windows | ❌ | **恒为 null** | 部分 | ✅ | ❌ | ❌ | ✅ |

Windows 上 `os.loadavg()` 返回 `[0, 0, 0]`，那是「机器完全空闲」的谎话，所以 win32 显式写 `null`。
`platform` 列会存进每一行，详情页据此解释为什么某些卡片是「—」。

### 两个已知近似

- `USER_HZ = 100` 和 `PAGE_SIZE = 4096` 是硬编码假设（Node 内置模块不暴露 `sysconf`）。
  主流 x86_64 Linux 成立；16k/64k 页的 arm64 内核上 `rssBytes` 会偏小 4~16 倍。
- 进程 CPU% 是「占单核的百分比」，多核机器上可以超过 100 / 核数不归一。

## 可空契约：`null` 永远不是 `0`

这是整个功能最容易被改坏的一条约定。

CPU 使用率和网络速率是**两次采样的增量**，下面三种情况没有有效增量：

1. 采集器刚启动，只有一份样本
2. 计数器回绕或清零（网卡 down/up、机器重启）
3. 两次采样间隔 ≤ 0 秒或 > 600 秒（进程被挂起太久，增量已无意义，重新播种基线）

这三种情况一律产出 `null`。**写 `0` 会让「没有数据」在图上长得和「机器很闲」一模一样**，
那是比没有图更糟的结果。这条约束在四层同时守住：

| 层 | 做法 |
|---|---|
| 采集器 `src/lib/host/metrics.ts` | 无基线时返回 `null`，不返回 0 |
| 入库校验 `src/lib/host/ingest.ts` | 非有限数一律落 `null`，不做 `Number(x) \|\| 0` |
| 分桶聚合 `bucketHostMetricSeries()` | 只平均**非 null** 值；桶内该字段全空 → `null` |
| 图表 `HostMetricsChart.tsx` | 每条 `<Line>` 都是 `connectNulls={false}`，空洞就画成断线 |

Agent 端还有一层：**第一份样本只用于播种基线，不上报**，所以第一条入库记录就带真实的 CPU 和网速。
worker 侧对应 `primeHostMetrics()`。

因此 `/nodes/<id>` 详情页在最新一行 `cpuPct === null` 时会显式提示「需要两次采样」，
而不是显示 0%。

## 安全保证

### 只记进程名，绝不碰命令行

进程名取自 `/proc/<pid>/comm`。采集器**永不读** `/proc/<pid>/cmdline`、`/proc/<pid>/environ`
或任何启动参数——命令行里经常带 `--password=`、`--token=`、数据库 DSN。

服务端入库时按 key 白名单**重建**对象，而不是把 agent 发来的数据原样 `JSON.stringify`：

```ts
// src/lib/host/ingest.ts
{ pid, name, cpuPct, rssBytes }   // 只有这四个 key 能进库
```

所以即使一个被攻破的、或者只是有 bug 的 agent 发来
`{ pid: 1, name: "nginx", cmdline: "--password=hunter2" }`，`cmdline` 也进不了数据库。

有四道测试守着这条：采集器 fixture 里放一个含密码的 `cmdline` 并断言它不出现在样本里、
对 `metrics.ts` 源码做 `/cmdline/i` 扫描（挡住未来「顺手加上命令行更方便排查」的改动）、
ingest 层断言 `cmdline`/`args`/`cmd`/`exe`/`environ` 全被剥掉、以及 `Object.keys` 精确断言。

**后续开发不得放宽这一条。**

### 上报数据一律不可信

| 规则 | 处理 |
|---|---|
| `ts` | **恒为服务端时间**，`agentTs` 只用于比较偏移，绝不入库 |
| 时钟偏移 > 300 秒 | 拒收整条 |
| `mem_used_pct` / `disk_max_used_pct` | 丢弃 agent 给的聚合值，由净化后的输入**服务端重算** |
| 所有数值 | 拒 `NaN` / `Infinity` / 非数字，按物理范围钳制；越界只让该列变 `null`，不拒整条 |
| 数组长度 | 磁盘 ≤ 16、网卡 ≤ 8、进程 ≤ 10 |
| 文本长度 | 挂载点 / 文件系统 / 网卡名 / 进程名截断到 64 字符，剥除控制字符 |
| 请求体 | `content-length > 65536` 直接 413（App Router 的 route handler **没有**默认体积限制，这个检查是承重的） |
| JSON 列 | 序列化后 > 4096 字符时整列置 `null`（半截 JSON 比没有更糟） |

### 公开边界

主机指标**任何情况下都不得进入 `/status` 或 `/api/status`**。挂载点路径和进程名比目标名称
更具辨识度，公开状态页只输出对外名称、状态和可用率。

`/nodes` 列表接口刻意**不含** `disks` / `netInterfaces` / `topProcesses`，明细只出现在
per-node 的 `/api/nodes/<id>/metrics`。

读接口与 `GET /api/targets/:id/probes` 同一约定：在 `AUTH_ENABLED=false` 的默认部署下不鉴权。
真要收紧的话**不能用 `isAuthorizedMutation()`**（它在 `AUTH_ENABLED=false` 时对所有人放行），
得走 `ALERT_BOT_PULL_TOKEN` 那样的独立令牌模式。

## 接口契约

### 上报

```text
POST /api/agent/host-metrics
Authorization: Bearer <节点 Token>
Content-Type: application/json

{ "sample": { "platform": "linux", "cpuPct": 12.3, "agentTs": 1700000000, ... } }
```

**一次只收一条样本**，没有 `samples[]` 批量模式。服务端时间纪律要求每行 `ts = now`，
一批缓存样本会全部塌到同一个时间戳上，正好毁掉这个功能要产出的时间序列。
60 秒粒度下，投递失败就丢弃才是诚实的数据。

响应：

```json
{ "accepted": 1, "rejected": 0, "serverTime": 1700000000 }
```

| 情况 | HTTP | 响应 |
|---|---|---|
| 正常 | 200 | `accepted: 1` |
| Token 无效或节点已停用 | 401 | `{"error":"未授权"}` |
| 请求体过大 | 413 | `{"error":"payload too large"}` |
| JSON 解析失败 / `sample` 不是对象 | 400 | — |
| 时钟偏移 > 300 秒 | **200** | `rejected: 1, reason: "clock_skew"` |
| 同节点 20 秒内已有记录 | **200** | `rejected: 1, reason: "duplicate"` |

业务性拒收返回 **200 而不是 4xx**，是因为 agent 的 `safeRun()` 把任何抛出都当成传输失败并做
30s→300s 退避——而退避修不好时钟偏移，还会连带拖住同一循环里的探测和 GFW 定时器。

接口在任何情况下都不打印请求体。

### 读取

```text
GET /api/nodes/<节点 ID>/metrics?range=24h|7d|30d
```

```json
{
  "nodeId": "__local__",
  "nodeName": "内置节点",
  "range": "24h",
  "bucketSeconds": 300,
  "freshSeconds": 180,
  "latest": { "ts": 1700000000, "isFresh": true, "cpuPct": 12.3, "disks": [], "topProcesses": [] },
  "series": [ { "ts": 1700000000, "cpuPct": 12.3, "cpuPctMax": 41.0, "sampleCount": 5 } ]
}
```

分桶复用延迟曲线那一套：24h → 5 分钟桶（288 点）、7d → 30 分钟桶（336 点）、30d → 1 小时桶。
每个桶额外带 `cpuPctMax` / `memUsedPctMax`，免得半小时均值把 100% 的尖峰抹平。
`latest.isFresh` 表示最新一行在 180 秒以内。

界面只提供 **24 小时 / 7 天**两个区间，因为保留期是 14 天，给 30 天会画出半张空图。

## 配置

### 服务端 / worker（也被 Agent 复用）

| 变量 | 默认 | 说明 |
|---|---|---|
| `HOST_METRICS_PROC_ROOT` | `/proc` | procfs 挂载点，容器里指向宿主机 procfs |
| `HOST_METRICS_ROOT_FS` | `/` | 磁盘统计的根前缀，容器里指向宿主机根文件系统 |
| `HOST_METRICS_DISK_MOUNTS` | 空（自动发现） | 逗号分隔的挂载点白名单 |
| `HOST_METRICS_NET_IFACES` | 空（自动发现） | 逗号分隔的网卡白名单 |
| `HOST_METRICS_TOP_PROCESSES` | `5` | 记录的进程数，`0` 表示完全不采集进程，上限 10 |

没有 `HOST_METRICS_ENABLED` 开关。本机采集很便宜（一次约几毫秒），而加开关就要在
`health.ts` 的 `getJobHealth` 和 `getWorkerHealth` 两处镜像特判，还会留下「关掉的任务却报
overdue」的坑。不想要进程明细的话用 `HOST_METRICS_TOP_PROCESSES=0`。

### Agent 端

| 变量 | 默认 | 说明 |
|---|---|---|
| `AGENT_HOST_METRICS` | `true` | 是否上报主机指标；接受 `1/true/yes/on` |
| `AGENT_HOST_METRICS_INTERVAL` | `60` | 上报间隔（秒） |

## Docker 部署注意事项（重要）

**容器里的 `/proc` 只对了一半。**

Compose 用 `network_mode: host` 共享网络命名空间，而且 Docker 本来就不虚拟化 procfs，所以
`/proc/stat`、`/proc/meminfo`、`/proc/loadavg`、`/proc/net/dev` **确实是宿主机数值**——
CPU、内存、负载、网络开箱即用就是对的。

但另外两项不是：

| 项 | 开箱即用时看到的 | 原因 |
|---|---|---|
| 磁盘 | 镜像的 overlay 层，不是宿主机磁盘 | `statfs("/")` 拿到的是容器文件系统 |
| 进程 Top | 只有 `node` 一个 | `readdir("/proc")` 受 PID 命名空间约束 |

想看宿主机真实数值，在 `docker-compose.yml` 的 `worker` 服务上挂载并指向：

```yaml
    environment:
      - HOST_METRICS_PROC_ROOT=/hostproc
      - HOST_METRICS_ROOT_FS=/hostfs
    volumes:
      - /proc:/hostproc:ro
      - /:/hostfs:ro
```

这是对标 node_exporter `--path.procfs` / `--path.rootfs` 的标准做法。
`/:/hostfs:ro` 会把整个宿主机文件系统只读暴露给容器，是一个实打实的攻击面扩大——
只有在你接受这个权衡时才开启，默认配置里是注释掉的。

还有一个容易看花眼的细节：`/proc/loadavg` 的「运行中/总数」**不受 PID 命名空间约束**
（是宿主机全局数），而 `readdir(/proc)` 受约束。采集器优先用 `readdir` 的计数，读不到才回退
`loadavg`，所以不挂载宿主机 procfs 时，你会看到进程数是个位数而负载却是宿主机的。

## 保留期与容量

每行约 800 B（25 个标量列约 165 B + 三个 JSON 列约 620 B + 索引项约 25 B），60 秒采样即
1440 行/天：

> **约 1.15 MB/天/节点 → 14 天保留期约 16 MB/节点**

保留期由每小时的数据清理任务执行（`src/lib/jobs/maintenance.ts`）：
`DELETE FROM host_metrics WHERE ts < now - 14 天`。比探测原始数据的 30 天更短，因为采样密度是
它的 5 倍。

**不做孤儿清理**（`node_id NOT IN probe_nodes`）：`/nodes` 页面删除节点时明确承诺「历史数据会
保留」，14 天保留期本来也会回收。

省空间的办法：`HOST_METRICS_TOP_PROCESSES=0` 省约 40%；远程节点把
`AGENT_HOST_METRICS_INTERVAL` 调到 300 省约 80%。

## 数据库

v12 迁移新建 `host_metrics` 表和 `idx_host_metrics_node_ts (node_id, ts)` 索引，纯新建、不改
任何既有表。`node_id` **无外键**，与 `probe_results.node_id` 一致。

只建这一个索引：读法永远是「某节点 + 某时间窗」。不为保留期清理再加 `ts` 单列索引——表只有约
2 万行/节点，每小时全扫免费，而第二个索引要给写入最频繁的表加约 25 B/行的写放大。

> ⚠️ **v12 是单向的。** `runMigrations()` 发现库版本高于程序支持版本时会抛
> 「数据库结构版本 N 高于应用支持的 M，拒绝降级启动」，回滚到 v11 镜像会让所有容器崩溃循环。
> 回退路径是按 [backup-restore.md](backup-restore.md) 从备份恢复，不是换镜像。

## 排障

**`/nodes` 显示「未上报主机指标」**
- 内置节点：确认 worker 在跑，`/api/health` 的任务列表里有 `host` 且没有 overdue
- 远程节点：确认 Agent 版本支持主机指标，且 `AGENT_HOST_METRICS` 没被设成 `false`

**CPU 和网速一直是「—」，其他都有值**
- 正常现象，第一个采样周期没有增量基线，等下一个周期
- 一直不恢复的话，检查是不是每轮都新建了采集器——它必须是模块级单例，增量状态存在闭包里

**磁盘显示的容量对不上宿主机 / 进程只有一个 `node`**
- 见上面的「Docker 部署注意事项」，需要挂载宿主机 procfs 和根文件系统

**负载、网络、进程全是「—」**
- 该节点不是 Linux。详情页会显示 `platform` 并说明原因

**上报一直被拒，日志里是 `clock_skew`**
- Agent 机器和服务端时钟偏差超过 300 秒，同步 NTP。这条不会触发退避，但数据会一直丢

**查数据库确认**

```bash
docker compose exec web node -e "
const db = require('better-sqlite3')('/app/data/server-ssl.db', { readonly: true });
console.log(db.prepare('SELECT node_id, ts, cpu_pct, mem_used_pct FROM host_metrics ORDER BY id DESC LIMIT 5').all());
"
```

## 阈值告警

worker 每分钟执行一次 `runHostAlertCheck()`，对每个已启用节点检查三种指标：

| 指标 | 默认阈值 | 环境变量 | 数据来源 |
|---|---|---|---|
| 磁盘最高使用率 | ≥ 90% | `HOST_ALERT_DISK_PCT` | `host_metrics.disk_max_used_pct` |
| 内存使用率 | ≥ 90% | `HOST_ALERT_MEM_PCT` | `host_metrics.mem_used_pct` |
| 5 分钟负载 | ≥ cpuCount × 2 | `HOST_ALERT_LOAD_RATIO` | `host_metrics.load5` / `cpu_count` |

连续 `HOST_ALERT_SUSTAINED_MIN`（默认 5）个采样周期超限后发送告警通知，
恢复后发送恢复通知。未达持续阈值就恢复的尖峰被静默关闭，不会产生通知。

设 `HOST_ALERT_ENABLED=false` 可关闭阈值告警，采集和展示不受影响。

### 边界行为

- **null 不是 0**：指标值为 null 时视为「没数据」，既不触发告警也不恢复告警。
- **指标陈旧**（超过 3 分钟未更新）：不开新告警，已开的告警保持 open——失联 ≠ 问题解决。
- **load 的 cpuCount 为 null**：跳过 load 检查（无法计算有效阈值）。
- **阈值运行时调整**：比较始终使用当前阈值，管理员调高阈值后低于新阈值的告警自动恢复。
- **升级通知**：复用全局 `ALERT_ESCALATION_STEPS` 阶梯。

### 数据库

v13 迁移新建 `host_alerts` 表，node-scoped，与 target-scoped 的 `incidents` 互不干扰。
唯一部分索引 `idx_host_alerts_open` 防止同一节点同一指标同时存在两个未恢复告警。
已恢复的告警保留 90 天，由维护任务清理。

### 告警配置

| 变量 | 默认 | 说明 |
|---|---|---|
| `HOST_ALERT_ENABLED` | `true` | 总开关；`false` 关闭告警 |
| `HOST_ALERT_DISK_PCT` | `90` | 磁盘阈值（%），50-99 |
| `HOST_ALERT_MEM_PCT` | `90` | 内存阈值（%），50-99 |
| `HOST_ALERT_LOAD_RATIO` | `2` | 负载比值，1-10 |
| `HOST_ALERT_SUSTAINED_MIN` | `5` | 持续分钟数，1-30 |
