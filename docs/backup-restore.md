# SQLite 备份与恢复

server-ssl 使用 SQLite 在线备份 API 生成一致性快照，不直接复制正在写入的
`server-ssl.db`、WAL 或 SHM 文件。默认每天 03:00 备份，并保留最近 14 份。

## 配置

| 环境变量 | 默认值 | 说明 |
|---|---:|---|
| `BACKUP_ENABLED` | `true` | 是否由 worker 执行首次及定时备份 |
| `BACKUP_CRON` | `0 3 * * *` | node-cron 表达式，按容器 `TZ` 执行 |
| `BACKUP_RETENTION` | `14` | 保留份数，允许 1–365 |
| `BACKUP_DIR` | `<DATA_DIR>/backups` | 备份目录；Compose 固定为 `/app/data/backups` |

管理登录后访问 `/backups` 可以创建、校验和下载备份。也可使用 API：

```bash
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" http://127.0.0.1/api/admin/backups
curl -H "Authorization: Bearer $ADMIN_TOKEN" http://127.0.0.1/api/admin/backups
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" \
  http://127.0.0.1/api/admin/backups/<backup-name>/verify
curl -OJ -H "Authorization: Bearer $ADMIN_TOKEN" \
  http://127.0.0.1/api/admin/backups/<backup-name>
```

每个快照创建后自动执行 SQLite `integrity_check`、外键检查、迁移版本检查，并读取
`targets`、`probe_results`、`incidents` 三张关键表的记录数。校验失败的临时文件不会进入备份列表。

## 恢复演练

恢复必须短暂停机。命令会先校验指定快照，再自动创建 `pre-restore` 快照；只有暂存库和
替换后的数据库都校验通过才会删除回滚文件。以下命令在仓库目录执行：

```bash
# 1. 创建并记下备份文件名
docker compose exec worker npm run db:backup
ls -lh data/backups

# 2. 停止所有可能写数据库的进程；Caddy 可继续运行并在此期间返回 502
docker compose stop web worker

# 3. 离线校验并恢复
docker compose run --rm --no-deps worker \
  npm run db:verify -- <backup-name>
docker compose run --rm --no-deps worker \
  npm run db:restore -- <backup-name> --confirm-offline

# 4. 启动并验收
docker compose up -d
docker compose ps
curl -fsS http://127.0.0.1/api/health
```

恢复命令的 JSON 输出包含结构版本以及目标、探测数据、事件数量。应与备份校验结果一致。
如恢复内容选错，可按同样步骤使用刚生成的 `server-ssl-pre-restore-*.sqlite` 再恢复。

不要在 Web 或 worker 运行时执行恢复。`--confirm-offline` 只是防误操作标记，不能代替停止服务。
