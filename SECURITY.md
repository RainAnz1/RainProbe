# 安全策略（Security Policy）

感谢你帮助保障 **RainProbe** 及其社区用户的部署安全。

## 受支持的版本

当前仅对最新主干发布版本提供安全修复更新：

| 组件 | 版本 | 支持状态 |
|---|---|---|
| RainProbe（Web + Worker） | `0.3.x`（`main`） | ✅ 支持 |
| RainProbe 飞书告警网关（`services/feishu-gateway`） | `1.4.x` | ✅ 支持 |
| 更早的历史版本 | `< 0.3.0` | ❌ 请升级至最新版本 |

## 报告安全漏洞（请勿公开提 Issue）

如果你在 RainProbe 或 `services/feishu-gateway` 中发现了潜在的安全漏洞（例如鉴权绕过、SSRF、命令注入、凭据泄露、签名校验缺陷等），**请勿直接创建公开的 GitHub Issue 或 Pull Request**。

请通过以下私密渠道提交报告：

1. **GitHub 私密安全通告（推荐）**：前往本仓库的 **Security → Advisories → Report a vulnerability** 提交私密报告。
2. 报告中建议包含：
   - 受影响的模块、文件路径与版本号 / Commit SHA
   - 漏洞触发条件与最小复现步骤（PoC）
   - 潜在影响评估（如是否需要管理员权限、是否受 `AUTH_ENABLED` 配置影响）
   - 可选的修复建议

维护团队通常会在 **72 小时内**确认收到报告，并在验证与修复完成后协调发布安全补丁及致谢说明。

## 自托管安全基线建议

在公网或生产环境部署 RainProbe 时，请务必核对以下安全配置（详见 [访问控制与令牌轮换文档](docs/security.md)）：

1. **公网必须开启管理鉴权**：确保 `.env` 中设置 `AUTH_ENABLED=true`，并使用 `openssl rand -hex 32` 生成高强度随机 `ADMIN_TOKEN`。切勿在无外层防护的公网环境设置 `AUTH_ENABLED=false` 或 `ALLOW_UNAUTHENTICATED_MUTATIONS=true`。
2. **隐藏只读监控拓扑（可选）**：若不希望公网访客查看监控目标列表与延迟图表，请在 `deploy/Caddyfile` 启用 Caddy `basic_auth` 或置于 VPN / Zero Trust 网关之后。
3. **保护独立通知拉取令牌**：`/api/integrations/notifications` 接口返回目标主机名、端口及错误原文，请为其配置高强度独立的 `ALERT_BOT_PULL_TOKEN`（未配置时默认返回 `404`）。
4. **妥善保管 Webhook 凭据**：飞书群机器人 Webhook URL、Telegram Bot Token、SMTP 密码及各类 `*_SECRET` 均属于敏感凭据，切勿提交至代码仓库或粘贴到公开 Issue 日志中。
