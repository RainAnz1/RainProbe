# 访问控制、登录限流与令牌轮换

## 鉴权开关与两种运行模式

RainProbe 的访问控制由环境变量 `AUTH_ENABLED` 控制，兼顾**公网安全暴露**与**受信任内网免登录运行**两种场景：

- **公网 / 共享网络模式（`AUTH_ENABLED=true`）**：后台页面和数据 API 要求有效管理员会话或 API 凭据。未填写密码时锁定后台。`/status` 和兼容入口 `/show` 仅在管理员开启发布后供访客查看；开启后名单为空时显示空状态。
- **受信任内网免登录模式（`AUTH_ENABLED=false`，未设置环境变量时的运行时回退值）**：
  - 界面隐藏登录入口，`/login` 提示「登录未启用」，登录接口返回 `409` 且不签发会话。
  - 所有访问者均拥有管理权限，可直接管理监控目标与标签。

> ⚠️ **安全警告**：`AUTH_ENABLED=false` 仅适用于家庭/企业内网、VPN（如 WireGuard / Tailscale）或已配置反向代理 `basic_auth` 的环境。**严禁在无外层防护的公网环境关闭鉴权**，否则任何访问者均可篡改或删除监控目标。

本页其余内容描述 `AUTH_ENABLED=true` 时的完整安全机制（HMAC 签名会话、失败限流、无中断令牌轮换与安全审计）。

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

- 浏览器访问管理页时转到 `/login`，账号默认 `admin`，密码为 `ADMIN_TOKEN`。可用 `ADMIN_USERNAME` 更改账号。
- 脚本可继续用 Bearer、`x-admin-token` 或原有令牌登录接口。启用鉴权后，读取目标、事件及图表的脚本也需要凭据。旧 `ALLOW_UNAUTHENTICATED_MUTATIONS` 配置不再授予管理权限。
- `/api/health/live` 和 `/api/health/ready` 供探针读取。`/api/health` 匿名响应仅提供健康摘要。外部通知流继续使用其独立拉取令牌。
- `PUT /api/admin/show` 需要管理授权。全局请求支持 `enabled`、`showAddresses`、`showLatency` 和 `groups`。只更新传入字段。`groups` 是完整的有序 `[{ "id": "web", "name": "网站" }]` 列表，移除分组后其节点归入「未分组」。
- 节点请求接受 `{"targetId":1,"alias":"官网","published":true,"showAddress":false,"groupId":"web"}`。`published:false` 撤下节点并保留配置，`groupId:null` 归入「未分组」。旧版 `{"targetId":1,"alias":"官网"}` 仍可发布，仅传空别名仍会撤下。
- 发布名单独立存储。升级时保留此前明确发布的服务，停用目标自动隐藏。地址仅在全局 `showAddresses` 和节点 `showAddress` 同时开启时发送到访客浏览器。两级地址开关初始均关闭，端口、内部名称、探测错误和告警内容不进入公开页。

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
```

重建 Web 容器后，在 `/login` 输入管理员账号和密码。每个来源 IP 在默认 15 分钟窗口内最多失败 5 次；
达到阈值后接口返回 `429` 和 `Retry-After`。计数与安全审计保存在 SQLite，重启后仍然有效。

## 无中断轮换

1. 生成新令牌。
2. 将原 `ADMIN_TOKEN` 临时移到 `ADMIN_TOKEN_PREVIOUS`，把新令牌写入 `ADMIN_TOKEN`。
3. 执行 `docker compose up -d --force-recreate web`，使用新令牌登录并验证管理操作。
4. 清空 `ADMIN_TOKEN_PREVIOUS`，再次重建 Web。旧令牌及其签名会话立即失效。

旧令牌过渡期间，`/security` 会显示提醒。不要长期保留 `ADMIN_TOKEN_PREVIOUS`。

## Caddy Basic Auth（未启用登录时的推荐防护）

未启用 `AUTH_ENABLED` 时，应用层不做任何拦截，Caddy Basic Auth 是唯一防线；启用登录后
它仍可作为第二层。启用整站 Basic Auth 会要求访客访问 `/status` 或 `/show` 时也通过代理鉴权。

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
