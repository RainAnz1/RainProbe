# PostgreSQL 可选后端

## 概述

默认使用 SQLite 单文件数据库，适合单机部署。当需要横向扩展（多 Web/Worker 实例）或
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
CREATE DATABASE server_ssl;
CREATE USER server_ssl_app WITH PASSWORD 'your_password';
GRANT ALL PRIVILEGES ON DATABASE server_ssl TO server_ssl_app;
```

首次启动时 Web 和 Worker 会自动运行迁移创建表结构。

## 从 SQLite 迁移到 PostgreSQL

### 1. 备份当前数据

```bash
npm run db:backup
npm run db:verify backups/最新备份.db
```

### 2. 准备 PostgreSQL

创建数据库（见上），配置 `DATABASE_URL`。

### 3. 运行迁移工具

```bash
npm run db:migrate-to-postgres
```

工具会：
1. 连接到 PostgreSQL 并创建 schema（自动运行迁移）
2. 从 SQLite 读取所有数据
3. 按依赖顺序插入 PostgreSQL（tags → targets → target_tags → probe_results → ...）
4. 验证行数一致性
5. 输出迁移报告

### 4. 切换配置

修改 `.env`：

```bash
DATABASE_TYPE=postgres
DATABASE_URL=postgresql://...
```

重启服务。

### 5. 验证

- 访问 `/api/health`，确认 `databaseType: "postgres"`
- 检查 Dashboard 目标列表和探测数据
- 观察 Worker 日志，确认探测任务正常

## Docker Compose 示例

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
    restart: unless-stopped

  web:
    # ...
    environment:
      DATABASE_TYPE: postgres
      DATABASE_URL: postgresql://server_ssl_app:${POSTGRES_PASSWORD}@postgres:5432/server_ssl
    depends_on:
      - postgres

  worker:
    # ...
    environment:
      DATABASE_TYPE: postgres
      DATABASE_URL: postgresql://server_ssl_app:${POSTGRES_PASSWORD}@postgres:5432/server_ssl
    depends_on:
      - postgres

volumes:
  postgres-data:

networks:
  backend:
```

## 横向扩展

PostgreSQL 后端支持：

- **多 Web 实例**：启动多个 `web` 容器，用负载均衡器（Nginx/Caddy）分发流量
- **多 Worker 实例**：每个 Worker 注册为独立探测节点，自动分担任务（按 `probe_nodes` 表）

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
| 备份               | 在线备份 API           | pg_dump / 物理备份     |
| 运维复杂度          | 低                    | 中                    |

## 方言差异处理

| 特性           | SQLite                  | PostgreSQL           | 处理方式          |
|----------------|------------------------|---------------------|------------------|
| 自增主键        | `INTEGER PRIMARY KEY AUTOINCREMENT` | `SERIAL` / `BIGSERIAL` | Schema 定义时自动适配 |
| 布尔值          | `INTEGER` (0/1)         | `BOOLEAN`           | Drizzle 自动转换  |
| 时间戳          | `INTEGER` (Unix 秒)      | `BIGINT`            | 统一用 Unix 秒    |
| JSON           | `TEXT`                  | `JSONB`             | Schema 定义时选择 |
| 并发事务        | `BEGIN IMMEDIATE`       | `BEGIN`             | 迁移代码分支处理  |

## 注意事项

1. **迁移不可逆**：PostgreSQL 数据无法直接导回 SQLite（schema 差异），需手动处理
2. **Worker 健康检查**：PostgreSQL 模式下不再检查 SQLite 文件大小，改为检查连接池状态
3. **备份策略**：PostgreSQL 使用 `pg_dump` 而非在线备份 API，需调整备份脚本
4. **分区策略**：大表（probe_results, ssl_checks, host_metrics）未来可按时间分区优化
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

```
Error: relation "targets" already exists
```

说明 PostgreSQL 数据库已有数据，清空后重试：

```sql
DROP SCHEMA public CASCADE;
CREATE SCHEMA public;
GRANT ALL ON SCHEMA public TO server_ssl_app;
```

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
- [x] SQLite 模式回归验证（224 个测试全过，VM Docker 部署健康，闭环验证无残留）
- [ ] PostgreSQL 实例上的集成测试与生产环境验证
