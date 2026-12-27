# PostgreSQL 可选后端

## 概述

默认使用 SQLite 单文件数据库，适合单机部署。当需要横向扩展（多 Web 实例，单个 Worker）或
更高的并发写入能力时，可切换到 PostgreSQL。

## 配置

### SQLite（默认）

```bash
DATABASE_TYPE=sqlite  # 可省略，默认值
DATA_DIR=/data
```

### PostgreSQL

```bash
DATABASE_TYPE=postgres
DATABASE_URL=postgresql://user:password@host:5432/server_ssl
```

连接池配置（可选）：

```bash
POSTGRES_MAX_CONNECTIONS=20
POSTGRES_IDLE_TIMEOUT_MS=30000
```

## 数据库创建

PostgreSQL 需提前创建数据库和用户：

```sql
CREATE USER server_ssl_app WITH PASSWORD 'your_password';
CREATE DATABASE server_ssl OWNER server_ssl_app;
```

Web 和 Worker 启动时自动执行迁移。首次创建版本表和后续结构变更都在同一个事务锁内执行，
多个实例同时启动时会依次检查版本。请确保连接账号可以在目标 schema 中建表并修改现有应用表。

### 升级到结构版本 20

升级前备份数据库，停止旧版 Web 和 Worker，再启动配套的新版本。版本 19 为
`targets` 增加编辑版本 `settings_revision` 和三类检查版本 `probe_revision`、`ssl_revision`、`gfw_revision`，为
`probe_results`、`ssl_checks` 和 `gfw_checks` 各增加 `revision`。
默认值均为 0，原有样本继续可用。SQLite 转 PostgreSQL 工具会随表复制这些列。
PostgreSQL 同时将维护窗口的结束时间改为 `BIGINT`，支持保存 2038 年之后的截止时间。

版本 20 为仍有有效主标签、但缺少对应 `target_tags` 记录的目标补齐关联。已有标签和其他关联保留。
PostgreSQL 会把 `ssl_checks.not_before` 和 `not_after` 转为 `BIGINT`，可保存 2038 年后到期的证书。
这一步需要锁表，证书历史较多时请预留维护窗口和表重写所需的磁盘空间。回退旧程序时需要一并恢复升级前的数据库。

## 从 SQLite 迁移到 PostgreSQL

### 1. 准备 PostgreSQL

优先准备空库，在运行工具的终端设置 `DATABASE_URL`。使用拥有应用表和序列的数据库账号。
迁移前备份两端数据库并暂停 Web 和 Worker 写入。工具会在导入期间锁定目标业务表，
保留外键检查，不需要切换 PostgreSQL 复制角色。

### 2. 运行迁移工具

```bash
npm run db:migrate-to-postgres
# 或指定源库文件
npm run db:migrate-to-postgres -- /path/to/server-ssl.db
```

工具默认读取 `DATA_DIR/server-ssl.db`，未设置 `DATA_DIR` 时读取 `./data/server-ssl.db`。
它从同一个只读快照分批读取，不修改源库或切换日志模式。若版本过新或缺少核心表，
工具会在连接目标库前停止。请确认文件路径及版本，必要时先升级旧库的副本。

- **迁到全新空库**时会复制目标、标签、探测和检查历史、事件、告警日志、通知事件流、审计和调度记录，
  以及公开页配置与发布名单。旧版 SQLite 没有公开页表时，新库保持默认关闭。
- **合并到已有实例**时，保留目标库的公开页配置、发布名单、心跳和任务状态。
  其余记录保留原 ID。遇到主键重复、标签重名或外键错误时停止，避免把样本关联到错误的服务。
  如果 PostgreSQL 已分配过编号，即使清空了业务表，也按已有实例处理。
- **目标、事件和通知只允许按编号追加**。每类编号都必须高于 PostgreSQL 中该类现存记录及序列已分配的最高编号。
  两端通知中保留的目标和事件编号也计入检查，防止历史告警关联到其他对象。
  已删除记录留下的空号可能仍被旧链接或拉取游标引用。发生编号冲突时，请改用全新空库。
- **提交前**逐表核对 PostgreSQL 新增行数和 SQLite 读取行数。旧只读源库中缺失的有效主标签关联会在导入时补齐并计入新增行数，源库保持不变。自增序列在同一事务内只向前调整，
  保留 SQLite 的历史分配位置，即使通知已全部清理也不会从头编号。
  导入失败时，本次业务数据变更整体回滚，之前独立完成的 PostgreSQL 结构升级仍保留。
  确认工具报告成功后再切换配置。

### 3. 切换配置

修改 `.env`：

```bash
DATABASE_TYPE=postgres
DATABASE_URL=postgresql://...
```

重启服务。

### 4. 验证

- 查看 Web 和 Worker 启动日志，确认出现 `[db] PostgreSQL 迁移完成`。
- 请求 `/api/health/ready`。迁移完成且数据库可读时返回 HTTP 200 和 `status=ready`，不依赖 Worker。
- 请求 `/api/health`。Worker 首次心跳前、任务失败或逾期时返回 HTTP 200 和 `status=degraded`，
  心跳超时返回 HTTP 503。登录后可在系统页核对最近心跳和探测时间。
- 检查总览中的目标列表，确认探测数据持续更新。`/api/health/live` 只检查 Web 进程是否响应。

## Docker Compose 示例

下例使用同一 Docker 网络，让 Web 和 Worker 等待 PostgreSQL 接受连接后再启动。
仓库默认 Compose 使用 `network_mode: host`。沿用主机网络时，请使用宿主机可访问的数据库地址，
不要同时配置 `networks`。

```yaml
services:
  postgres:
    image: postgres:17-alpine
    environment:
      POSTGRES_DB: server_ssl
      POSTGRES_USER: server_ssl_app
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
    volumes:
      - postgres-data:/var/lib/postgresql/data
    networks:
      - backend
    healthcheck:
      test: ["CMD", "pg_isready", "-h", "127.0.0.1", "-U", "server_ssl_app", "-d", "server_ssl"]
      interval: 5s
      timeout: 3s
      retries: 12
    restart: unless-stopped

  web:
    # ...
    environment:
      DATABASE_TYPE: postgres
      DATABASE_URL: postgresql://server_ssl_app:${POSTGRES_PASSWORD}@postgres:5432/server_ssl
    networks:
      - backend
    depends_on:
      postgres:
        condition: service_healthy

  worker:
    # ...
    environment:
      DATABASE_TYPE: postgres
      DATABASE_URL: postgresql://server_ssl_app:${POSTGRES_PASSWORD}@postgres:5432/server_ssl
    networks:
      - backend
    depends_on:
      postgres:
        condition: service_healthy

volumes:
  postgres-data:

networks:
  backend:
```

## 横向扩展

PostgreSQL 后端支持：

- **多 Web 实例**：启动多个 `web` 容器，用负载均衡器（Nginx/Caddy）分发流量
- 探测 worker 运行一个实例。

SQLite 后端**不支持**多 Web 实例（WAL 模式下读共享，但仍有写冲突风险），
Worker 也只能单实例运行。

## 性能对比

| 场景               | SQLite (WAL)          | PostgreSQL            |
|--------------------|----------------------|----------------------|
| 单机低并发          | 优秀（零配置）         | 良好（需外部服务）      |
| 单机高并发写入      | 中等（锁竞争）         | 优秀（MVCC）          |
| 多实例读           | 良好                  | 优秀                  |
| 多实例写           | 不支持                | 优秀                  |
| 数据库大小 > 10GB   | 中等（文件操作开销）    | 优秀（B树优化）        |
| 备份               | SQLite `.backup`       | pg_dump / 物理备份     |
| 运维复杂度          | 低                    | 中                    |

## 方言差异处理

| 特性           | SQLite                  | PostgreSQL           | 处理方式          |
|----------------|------------------------|---------------------|------------------|
| 自增主键        | `INTEGER PRIMARY KEY AUTOINCREMENT` | `SERIAL` / `BIGSERIAL` | Schema 定义时自动适配 |
| 布尔值          | `INTEGER` (0/1)         | `BOOLEAN`           | Drizzle 自动转换  |
| 时间戳          | `INTEGER` (Unix 秒)      | `INTEGER`，维护截止时间和证书有效期为 `BIGINT` | 统一用 Unix 秒 |
| JSON           | `TEXT`                  | `TEXT`              | 由应用序列化 |
| 并发事务        | `BEGIN IMMEDIATE`       | `BEGIN`             | 迁移代码分支处理  |

## 注意事项

1. **迁移不可逆**：PostgreSQL 数据无法直接导回 SQLite（schema 差异），需手动处理
2. **Worker 健康检查**：通过数据库查询和 worker 心跳判断
3. **备份策略**：可使用 `pg_dump` 做外部备份
4. **分区策略**：大表（probe_results, ssl_checks）未来可按时间分区优化
5. **时区**：PostgreSQL 默认存储 UTC，读写时需注意时区转换（当前系统用 Unix 时间戳，无影响）

## 故障排查

### 连接失败

```
Error: connect ECONNREFUSED 127.0.0.1:5432
```

检查：
- PostgreSQL 服务是否启动
- `DATABASE_URL` 配置是否正确
- 防火墙/网络策略

### 迁移失败

如果 Web 启动时数据库不可达或迁移失败，`/api/health/ready` 和 `/api/health` 会返回 HTTP 503，
Worker 启动失败并退出。Web 进程会保留这次初始化失败的结果，数据库恢复后需要重新启动 Web。

1. 查看启动日志中的首次报错，核对连接地址、数据库权限和迁移版本。若数据库版本高于程序支持的版本，
   请改用匹配的程序版本，保留现有数据和迁移记录。
2. 排除故障后重启 Web 和 Worker。仅恢复了网络或权限时，已创建的容器可用
   `docker compose restart web worker` 重启。修改了环境变量或首次启动时容器尚未创建，
   请运行 `docker compose up -d web worker` 应用配置。
3. 按上面的验证步骤确认数据库就绪、Worker 恢复心跳且有新样本写入。

### 性能问题

- 检查 `EXPLAIN ANALYZE` 查询计划
- 确认索引已创建（迁移自动创建）
- 调整 PostgreSQL 配置（`shared_buffers`, `work_mem`）
- 考虑为大表分区（见上文）

## 实现进度

- [x] 环境变量与配置模块（`src/lib/db/config.ts`）
- [x] PostgreSQL 依赖与连接抽象（`src/lib/db/index.ts`）
- [x] 双 Schema 定义（`schema.sqlite.ts` + `schema.pg.ts`）
- [x] 迁移系统双轨（`migrate.ts` SQLite + `migrate-pg.ts` PG）
- [x] 查询层全异步化（兼容 PG 异步驱动）
- [x] API Routes / Worker / Jobs 异步适配
- [x] SQL 方言兼容（布尔值、日期函数、聚合函数）
- [x] Docker Compose 配置更新
- [x] 部署文档
- [x] SQLite → PostgreSQL 数据迁移工具（`npm run db:migrate-to-postgres`）
- [x] 双后端配置与 Schema 一致性测试（`tests/pg-config.test.ts`）
- [ ] 结构版本 20 的 SQLite 升级与回归验证
- [ ] PostgreSQL 实例上的集成测试与生产环境验证
