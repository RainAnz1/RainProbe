# 生产运行手册

本文用于单副本 Docker Compose 部署。执行升级或恢复前，先确认当前目录中的 `.env` 已配置且未被
提交到 Git。所有 Webhook、飞书地址和管理令牌都按凭据处理，不要写入命令历史、工单或日志。

## 发布前检查

1. 在隔离环境执行 `npm ci`、`npm run check`、镜像构建和 `docker compose config -q`。
2. 确认 `SHUTDOWN_DRAIN_MS` 小于 `SHUTDOWN_GRACE_MS`，且 Compose 的 `stop_grace_period` 更长。
3. 备份 `reminder-data` 数据卷并验证压缩包可以列出内容。
4. 确认反向代理只通过 HTTPS 暴露服务，并使用 `/health/ready` 判断是否接收流量。
5. 已配置 `TEST_API_TOKEN` 时，先通过受保护的固定内容测试投递接口验证默认或命名路由；否则分别
   发送一次 server-ssl 测试告警和已启用适配器的测试告警，确认飞书只收到一次。
6. 检查投递历史和指标时只使用各自的独立管理令牌。
7. 使用 `npm run verify:deployment` 检查健康、版本和指标；只有计划发送测试消息时才设置
   `RUN_TEST_DELIVERY=true`。

## Prometheus 与 Grafana

将 `observability/prometheus-rules.yml` 挂载到 Prometheus 规则目录，并确保抓取任务名称为
`server-reminder-feishu`。部署后使用 `promtool check rules` 校验规则，再确认 Prometheus Rules 页面
中的五条规则均已加载。规则和 Dashboard 不包含来源名、路由名或用户输入标签。

在 Grafana 导入 `observability/grafana-dashboard.json` 并选择 Prometheus 数据源。正常状态下服务状态
应为 UP、当前熔断路由为 0；测试投递后，投递和飞书请求面板应出现成功计数。告警规则本身不得回送
到正在故障的同一个飞书路由，建议配置独立的兜底通知渠道。

部署验收工具默认不发送消息。显式测试投递受 `TEST_DELIVERY_COOLDOWN_SECONDS` 限制，若近期已经测试，
应等待冷却结束后再执行，不要通过修改数据库或重启绕过冷却。

## 健康与关闭语义

- `/health/live` 返回 200 表示进程仍存活。
- `/health/ready` 返回 200 表示可以接收新告警；返回 503 和 `status=draining` 时应停止转发新流量。
- draining 阶段的新投递返回 503 和 `Retry-After: 1`，调用方应稍后重试。
- 超过 `SHUTDOWN_GRACE_MS` 的连接会被强制断开，进程会以失败状态结束，便于编排系统发现异常。

## Webhook 密钥轮换

轮换必须保持一个有界迁移窗口，不能只配置旧密钥，也不要长期保留 `previous`：

1. 生成至少 32 字节的新随机密钥，不要写入命令历史或日志。
2. 网关使用新密钥作为当前值，并把原密钥放入对应的 `*_SECRET_PREVIOUS` 或来源
   `previousSecret`；重新部署后先检查 readiness。
3. 将上游调用方切换为新密钥并执行一次端到端测试，确认飞书业务响应成功。
4. 从网关删除旧密钥并再次部署，确认旧密钥请求返回 401、新密钥仍正常投递。

server-ssl、根通用入口和每个来源应分别轮换，避免一次变更多个故障域。若上游切换失败，在删除
旧密钥前回滚上游即可；不要在网关日志、投递历史或工单中记录任一密钥。

## 飞书路由熔断

默认情况下，同一飞书路由连续失败 5 次会熔断 60 秒。熔断期间入口返回 502 和 `Retry-After`，
上游应按现有策略退避，不要立即循环重试。观察 `server_reminder_feishu_circuit_open_routes`、
`server_reminder_feishu_circuit_rejections_total` 以及固定 `outcome` 的飞书请求计数判断影响范围。

冷却结束时网关只放行一个探测请求；成功后自动恢复，失败则再次冷却。熔断按路由隔离且状态仅驻留
内存，进程重启会清空。排障时应检查飞书机器人是否启用、Webhook 是否失效、出口网络与飞书业务码，
不要通过反复重启绕过熔断。确需关闭时设置 `FEISHU_CIRCUIT_FAILURE_THRESHOLD=0` 并重新部署。

## 数据卷备份

备份会短暂停止服务，以确保 SQLite 已关闭并完成一致性落盘：

```bash
mkdir -p backups
docker compose stop reminder
docker compose run --rm --no-deps --user 0 \
  --volume "$PWD/backups:/backup" \
  --entrypoint sh reminder \
  -c 'tar -czf /backup/reminder-data.tar.gz -C /app/data .'
tar -tzf backups/reminder-data.tar.gz
docker compose up -d
curl -fsS http://127.0.0.1:3100/health/ready
```

每次备份完成后，把压缩包复制到访问受控的外部存储并使用日期或发布版本重命名。本数据库不保存
Webhook 地址、共享密钥或完整告警正文，但仍包含来源名、请求 ID 和不可逆事件摘要，应按内部运维
数据保护。

## 恢复演练

恢复会覆盖当前 SQLite 文件，必须先保留当前数据卷备份，并确认使用的是目标压缩包：

```bash
tar -tzf backups/reminder-data.tar.gz
docker compose stop reminder
docker compose run --rm --no-deps --user 0 \
  --volume "$PWD/backups:/backup:ro" \
  --entrypoint sh reminder \
  -c 'rm -f /app/data/reminder.db /app/data/reminder.db-shm /app/data/reminder.db-wal && tar -xzf /backup/reminder-data.tar.gz -C /app/data && chown -R node:node /app/data'
docker compose up -d
curl -fsS http://127.0.0.1:3100/health/ready
```

恢复后查询一页脱敏投递历史，并重复发送一个已成功事件，确认历史可读且幂等状态生效。

## 从独立仓库迁移

1. 按上文备份现有 `reminder-data` 数据卷，并保留原先的网关 `.env`。
2. 在 `server-ssl` 工作树进入 `services/feishu-gateway`，将网关的 `.env` 放进此目录。
3. 在原来运行网关的同一台 Docker 主机上，从新目录执行 `docker compose up -d --build`。
   默认项目名仍为 `server-reminder-feishu`，对应的旧数据卷为
   `server-reminder-feishu_reminder-data`。此前用 `-p` 或 `COMPOSE_PROJECT_NAME` 指定过
   其他项目名的部署，需要继续使用原项目名。
4. 检查 `/health/ready`、投递历史和已接入来源。现有请求路径及默认回环端口 3100 可沿用。

## 升级与回滚

以下命令在 `services/feishu-gateway` 内执行。旧仓库的历史标签保存在 `feishu-gateway/v*`，
其提交仍是原来的独立网关目录结构。

```bash
git pull --ff-only
docker compose build --pull
docker compose up -d
curl -fsS http://127.0.0.1:3100/health/ready
docker compose ps
```

如果 readiness 未恢复或测试告警失败，先保存容器日志和当前数据卷备份，再切回经过验证的旧提交并
重新构建。当前数据库迁移保持向后兼容；只有发布说明明确指出不兼容时才需要同时恢复旧数据卷。

## V1.x 发布门槛

- 主分支工作树干净，版本、README、环境变量示例和运行手册一致。
- 自动化测试、镜像构建、Compose 校验和虚拟机端到端测试全部通过。
- 在目标环境完成一次“备份 → 升级 → 测试告警 → 回滚或恢复”演练。
- `server-ssl` 保持健康，其 Webhook 失败重试和网关幂等行为均已验证。
- 确认日志、错误响应、历史接口和指标中没有出现 Webhook URL、签名密钥或完整告警正文。
