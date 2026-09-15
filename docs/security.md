# 访问控制、登录限流与令牌轮换

## 当前默认：不启用登录

本实例面向组织内部使用，鉴权总开关 `AUTH_ENABLED` **默认为 `false`**：

- 界面不显示登录入口，`/login` 只提示「登录未启用」，登录接口返回 `409` 且不签发会话。
- 所有访问者都拥有管理权限，可以新增、编辑、删除目标，立即检测，管理标签，以及创建和
  下载数据库备份。
- `ADMIN_TOKEN` 等配置即使已经写在 `.env` 里也不会生效，但会原样保留，随时可以启用。

> 因此这种配置只适合内网、VPN 或已有外层防护的部署。公网直接暴露意味着任何人都能删除
> 监控目标并下载整个数据库备份。

本页其余内容描述**启用鉴权后**的行为；登录、签名会话、失败限流和安全审计的代码没有删除，
启用后即完整恢复。

## 启用登录

在 `.env` 中打开总开关并配置强随机令牌，然后重建 Web 容器：

```dotenv
AUTH_ENABLED=true
ADMIN_TOKEN=用 openssl rand -hex 32 生成的值
```

```bash
docker compose up -d --force-recreate web
```

## 启用鉴权后的默认权限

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
AUTH_ENABLED=true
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

## Caddy Basic Auth（未启用登录时的推荐防护）

未启用 `AUTH_ENABLED` 时，应用层不做任何拦截，Caddy Basic Auth 是唯一防线；启用登录后
它仍可作为第二层，让监控数据本身也不公开。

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

`/security` 展示最近 100 条记录，包括登录成功、登录失败、限流、退出和被拒绝的
管理请求。记录来源 IP、User-Agent、路径和必要结果，不记录令牌、Cookie 或请求体；默认保留
180 天，由每小时维护任务清理。未启用鉴权时不再产生越权拒绝记录，页面只显示历史数据。
