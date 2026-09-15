# 访问控制、登录限流与令牌轮换

## 默认权限

- 所有人可以读取监控状态、事件和图表。
- 新增、编辑、删除、立即检测、标签和备份管理等操作必须具有管理员权限。
- 未设置 `ADMIN_TOKEN` 时，管理操作默认返回 `401`，实例保持只读。
- `ALLOW_UNAUTHENTICATED_MUTATIONS=true` 仅用于旧内网部署临时迁移；公网严禁启用。

登录成功后浏览器保存的是由管理员令牌签名的 HttpOnly Cookie，不包含原始令牌。退出登录会
删除新旧 Cookie。令牌被替换后，由旧令牌签发的会话也会失效。

## 初次配置

在服务器生成强随机令牌并写入 `.env`，不要提交到 Git：

```bash
openssl rand -hex 32
```

```dotenv
ADMIN_TOKEN=上一步生成的值
ADMIN_TOKEN_PREVIOUS=
ADMIN_SESSION_DAYS=30
LOGIN_RATE_LIMIT_MAX=5
LOGIN_RATE_LIMIT_WINDOW_SECONDS=900
ALLOW_UNAUTHENTICATED_MUTATIONS=false
```

重建 Web 容器后，在 `/login` 输入令牌。每个来源 IP 在默认 15 分钟窗口内最多失败 5 次；
达到阈值后接口返回 `429` 和 `Retry-After`。计数与安全审计保存在 SQLite，重启后仍然有效。

## 无中断轮换

1. 生成新令牌。
2. 将原 `ADMIN_TOKEN` 临时移到 `ADMIN_TOKEN_PREVIOUS`，把新令牌写入 `ADMIN_TOKEN`。
3. 执行 `docker compose up -d --force-recreate web`，使用新令牌登录并验证管理操作。
4. 清空 `ADMIN_TOKEN_PREVIOUS`，再次重建 Web。旧令牌及其签名会话立即失效。

旧令牌过渡期间，`/security` 会显示提醒。不要长期保留 `ADMIN_TOKEN_PREVIOUS`。

## Caddy Basic Auth（可选第二层）

应用层认证只限制变更操作；若监控数据本身也不应公开，可再启用 Caddy Basic Auth。

先生成密码哈希：

```bash
docker run --rm caddy:2 caddy hash-password --plaintext '替换为强密码'
```

将输出写入 `deploy/Caddyfile`：

```caddyfile
{$DOMAIN} {
    encode gzip
    basic_auth {
        admin <粘贴 bcrypt 哈希>
    }
    reverse_proxy 127.0.0.1:3000
}
```

再执行 `docker compose up -d --force-recreate caddy`。不要把明文密码或管理员令牌写入
`Caddyfile`、README 或 Git 提交。

## 审计范围

`/security` 仅向管理员展示最近 100 条记录，包括登录成功、登录失败、限流、退出和被拒绝的
管理请求。记录来源 IP、User-Agent、路径和必要结果，不记录令牌、Cookie 或请求体；默认保留
180 天，由每小时维护任务清理。
