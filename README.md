# server-reminder-feishu

一个轻量、安全的告警网关：接收 [`server-ssl`](https://github.com/xiaoyu-rainy-studio/server-ssl)
发出的 HMAC 签名 Webhook，将告警转换为飞书群自定义机器人的消息卡片。

## 为什么单独部署

`server-ssl` 负责探测、事件判定、渠道去重和失败退避；本项目只负责入口验签与飞书投递。
飞书机器人凭据因此可以集中保存在网关中，未来其他监控系统也可以复用这一服务。

```text
server-ssl ──签名 Webhook──> server-reminder-feishu ──消息卡片──> 飞书群机器人
```

## 安全与投递语义

- 严格验证 `X-Server-SSL-Timestamp` 和 `X-Server-SSL-Signature`。
- 签名内容为 `<timestamp>.<原始 JSON 请求体>`，算法为 HMAC-SHA256。
- 默认拒绝与网关时间相差超过 300 秒的请求。
- 只有飞书 HTTP 状态及业务响应码都成功时才返回 200。
- 飞书失败时返回 502，由 `server-ssl` 现有退避机制继续重试。
- Webhook 地址和密钥不会出现在配置状态、日志或仓库中。

## 本地运行

需要 Node.js 22 或更高版本。

```bash
npm ci
cp .env.example .env
# 编辑 .env，填写共享密钥与飞书机器人配置
npm run dev
```

验证：

```bash
npm run check
```

## Docker Compose 部署

```bash
cp .env.example .env
# 编辑 .env
docker compose up -d --build
curl -fsS http://127.0.0.1:3100/health/ready
```

Compose 默认只将服务发布到宿主机 `127.0.0.1:3100`。生产环境应通过 Caddy、Nginx 或其他
反向代理提供 HTTPS，不建议把容器端口直接暴露到公网。

## 接口

### `POST /api/v1/alerts/server-ssl`

请求体与 `server-ssl` 当前通用 Webhook 完全兼容：

```json
{"title":"服务器异常","body":"example.com 探测失败","ts":1700000000}
```

必需请求头：

```text
Content-Type: application/json
X-Server-SSL-Timestamp: 1700000000
X-Server-SSL-Signature: sha256=<64 位十六进制 HMAC>
```

响应：

- `200`：飞书确认接收成功。
- `400/401/413/415`：载荷、签名或请求格式无效，不应重试。
- `502`：飞书投递失败，`server-ssl` 会按照现有规则退避重试。

### 健康检查

- `GET /health/live`：进程存活。
- `GET /health/ready`：配置已在启动时验证，服务可以接收告警。

## 与 server-ssl 联动

在本项目 `.env` 中配置：

```env
SERVER_SSL_WEBHOOK_SECRET=<至少 32 字节的共享密钥>
FEISHU_WEBHOOK_URL=<飞书群自定义机器人 Webhook>
FEISHU_SECRET=<可选，飞书机器人签名密钥>
```

在 `server-ssl` 的 `.env` 中配置相同的共享密钥：

```env
ALERT_WEBHOOK_URL=https://reminder.example.com/api/v1/alerts/server-ssl
ALERT_WEBHOOK_SECRET=<相同的共享密钥>
```

如果所有飞书通知都通过本项目发送，请将 `server-ssl` 中的 `ALERT_FEISHU_WEBHOOK_URL` 和
`ALERT_FEISHU_SECRET` 留空，避免直连渠道和网关渠道重复通知。重新构建并启动 `server-ssl` 后，
可在它的 `/alerts` 页面点击 Webhook 渠道的“发送测试”进行端到端验收。

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---:|---|
| `HOST` | `0.0.0.0` | HTTP 监听地址 |
| `PORT` | `3000` | HTTP 监听端口 |
| `TZ` | `Asia/Shanghai` | 飞书卡片时间显示时区 |
| `SERVER_SSL_WEBHOOK_SECRET` | 无 | 必填，共享 HMAC 密钥，至少 32 字节 |
| `WEBHOOK_MAX_CLOCK_SKEW_SECONDS` | `300` | 最大允许时间偏差 |
| `FEISHU_WEBHOOK_URL` | 无 | 必填，飞书群机器人地址 |
| `FEISHU_SECRET` | 空 | 可选，飞书机器人签名密钥 |
| `FEISHU_TIMEOUT_MS` | `10000` | 飞书请求超时，100-60000 毫秒 |

