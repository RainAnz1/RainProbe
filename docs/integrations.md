# 外部通知机器人对接

本文件是 RainProbe（向后兼容原 `server-ssl` 1.x 协议标识）对外输出告警事件的**契约**，供消费结构化事件的通知机器人项目
照此实现接收端。

RainProbe 内置的 Telegram / 邮件 / Webhook / 飞书四个发送渠道仍然保留可用，本对接层是**额外**
的一条结构化出口：内置渠道输出的是给人看的中文标题正文，而这里输出的是可路由、可模板化的
结构化字段，适合由外部机器人自己决定推送到哪个群、用什么卡片样式。

同仓库的[飞书告警网关](../services/feishu-gateway/README.md)使用内置通用 Webhook 渠道接收
`{title, body, ts}`，通过 `ALERT_WEBHOOK_URL` 和 `ALERT_WEBHOOK_SECRET` 配置。

## 两种投递方式

| 方式 | 触发者 | 适用场景 |
|---|---|---|
| **推送**（Push） | server-ssl 主动 POST | 机器人有公网可达地址，要求低延迟 |
| **拉取**（Pull） | 机器人定时 GET | 机器人在内网、无公网入口，或希望自己控制消费节奏 |

两种方式的载荷**完全一致**，由同一个构造函数产生。可以只用一种，也可以两种都开：
两边都带同一个去重键 `id`，接收端按完整的 `id` 去重即可。
`id` 是**带有效期的去重键**，去重时必须设 TTL，详见下面的
[`id` 的去重语义](#id-的去重语义)。

事件会先写入服务端的 `notification_outbox` 事件流，再进入推送渠道。因此**即使一个推送渠道都
没配置，拉取方依旧能拿到完整事件**。事件流保留 90 天，由每小时的数据清理任务自动过期。

## 通知载荷

```json
{
  "version": 1,
  "id": "down:open:12",
  "ts": 1700000000,
  "kind": "down",
  "action": "open",
  "level": null,
  "severity": "critical",
  "title": "🔴 生产 API 不可用",
  "body": "api.example.com:443 本轮探测失败：connect ETIMEDOUT",
  "target": {
    "id": 6,
    "name": "生产 API",
    "host": "api.example.com",
    "port": 443,
    "tag": "生产"
  },
  "node": null,
  "incidentId": 12,
  "hostAlertId": null,
  "source": { "app": "server-ssl", "version": "0.3.2" }
}
```

历史 `kind=host`（主机资源告警）的载荷形态不同：`target` 为 `null`，改由 `node` 承载上下文，
关联 id 在 `hostAlertId` 而不是 `incidentId`：

```json
{
  "version": 1,
  "id": "host:disk:open:31",
  "ts": 1700000000,
  "kind": "host",
  "action": "open",
  "level": null,
  "severity": "warning",
  "title": "⚠️ 主机告警：磁盘使用率超限",
  "body": "香港节点 磁盘使用率 93%，超过阈值 90%\n已持续 7 分钟",
  "target": null,
  "node": { "id": "hk-1", "name": "香港节点", "region": "HK" },
  "incidentId": null,
  "hostAlertId": 31,
  "source": { "app": "server-ssl", "version": "0.3.2" }
}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `version` | number | 载荷契约版本，当前为 `1`。接收端应拒绝或降级处理不认识的版本 |
| `id` | string | **去重键**，等于服务端的告警去重键。按完整字符串比较，不要解析内部格式。有效期见下文 |
| `ts` | number | 事件生成时间，Unix 秒 |
| `kind` | string | `down` \| `ssl` \| `gfw` \| `host` \| `test` |
| `action` | string | `open` 新发生 \| `resolved` 已恢复 \| `escalate` 持续故障升级 \| `test` 管理员测试 |
| `level` | number \| null | 升级等级（1 起）；非升级通知为 `null` |
| `severity` | string | `critical` \| `warning` \| `info` \| `recovery`，可直接映射卡片颜色 |
| `title` | string | 中文标题，可直接展示 |
| `body` | string | 中文正文，可直接展示 |
| `target` | object \| null | 监测目标上下文；`kind=host` 与测试通知为 `null` |
| `node` | object \| null | 探测节点上下文 `{id, name, region}`；`kind=host` 必有值，其余当前恒为 `null` |
| `incidentId` | number \| null | 关联事件 id，可用于拼接事件详情链接；`kind=host` 恒为 `null` |
| `hostAlertId` | number \| null | 主机告警关联 id，只有 `kind=host` 有值 |
| `source` | object | 发送方标识与版本 |

### `id` 的去重语义

`id` 用于区分通知。同一条通知在推送重试和拉取时使用同一个 `id`。请将它视为不透明字符串，
用 `kind`、`action` 和 `level` 判定通知类型，用 `incidentId` 关联同一次故障的告警、升级和恢复。

| 通知 | `id` 示例 | 服务端去重规则 |
|---|---|---|
| 连接异常、可达性异常和升级 | `down:open:12`、`down:escalate:12:L2` | 按事件和通知类型区分，升级按等级区分 |
| SSL 状态异常或临期 | `ssl:6:status:connection_error:incident:42`、`ssl:6:d7:incident:42` | 同一事件的同一状态或到期档位在 10 天内去重，满 10 天后仍可再次提醒 |
| SSL 恢复 | `ssl:resolved:42` | 按事件区分 |

升级时，如果事件流中已有同一 SSL 事件、同一状态或档位的旧键（例如 `ssl:6:d7`），
该项继续沿用旧键，保留已有投递和重试记录。恢复后再次发生同类故障会使用新键，
即使两次故障相隔不到 10 天也会再次告警。新旧键都遵循第 1 版载荷契约。

接收端按完整的 `id` 去重并**设置 24 小时 TTL**（Redis `SET id 1 EX 86400 NX`），
避免永久去重吞掉 10 天后的 SSL 提醒。重试时 `ts` 会变化，请勿将它拼入去重键。

### 兼容性承诺

契约**只增字段，不改语义，不删字段**。接收端必须忽略未知字段。任何不兼容变更都会提升
`version`，且在一段时间内新旧版本并行输出。

`severity` 的推导规则：`action=resolved` → `recovery`；`action=test` → `info`；
`kind=down` → `critical`；其余 → `warning`。升级通知显式标记为 `critical`。

## 推送模式

在 server-ssl 的 `.env` 中配置：

```bash
# 机器人接收地址
ALERT_BOT_URL=https://bot.example.com/hooks/server-ssl
# 可选但强烈建议：HMAC-SHA256 签名密钥
ALERT_BOT_SECRET=<openssl rand -base64 32>
```

server-ssl 会以 `POST` + `Content-Type: application/json` 发送上面的载荷，超时 10 秒。
**接收端必须在 2xx 内返回**，非 2xx 视为失败。

告警和升级推送失败后依次退避 1 分钟、5 分钟、15 分钟、1 小时，之后最多 6 小时。
达到最早重试时间后，下一轮调度仍满足同一通知的发送条件时才会重试。
恢复和测试通知只发送一次，失败后不自动重试。机器人需要补齐中断期间的事件时，
可通过拉取接口按游标读取保留期内的事件，并按 `id` 去重。

### 签名校验

设置 `ALERT_BOT_SECRET` 后请求会带两个头：

```text
X-Server-SSL-Timestamp: 1700000000
X-Server-SSL-Signature: sha256=<64 位十六进制 HMAC>
```

签名基串是 `<timestamp>.<原始 JSON 请求体>`。**必须用原始请求体验签**，不能先 `JSON.parse`
再 `JSON.stringify`——键顺序和空白都会变，签名必然对不上。

```js
import { createHmac, timingSafeEqual } from "node:crypto";

// 注意：rawBody 必须是未经解析的原始 Buffer/字符串
export function verify(rawBody, timestamp, signature, secret) {
  // 拒绝时间戳偏差过大的请求，防重放
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");
  const a = Buffer.from(signature.replace(/^sha256=/, ""), "hex");
  const b = Buffer.from(expected, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
```

Express 里取原始体：`app.use(express.raw({ type: "application/json" }))`，
或 `express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } })`。

## 拉取模式

在 server-ssl 的 `.env` 中配置：

```bash
# 留空时接口返回 404，功能默认关闭
ALERT_BOT_PULL_TOKEN=<openssl rand -base64 32>
```

```text
GET /api/integrations/notifications?since=<游标>&limit=<1..200>
Authorization: Bearer <ALERT_BOT_PULL_TOKEN>
```

响应：

```json
{
  "notifications": [ /* 上面的载荷，按 id 升序 */ ],
  "nextCursor": 42,
  "serverTime": 1700000000
}
```

- `since` 是**上一次返回的 `nextCursor`**（不含），由消费方自己持久化。初次接入用
  `?since=latest` 可以只取到当前游标、跳过全部历史事件，避免一上线就往群里刷一屏旧告警。
- `limit` 默认 50，钳制在 1..200。返回条数等于 `limit` 时说明可能还有更多，应立即再拉一次。
  少数情况下事件流里有载荷损坏的行会被跳过，返回条数小于 `limit` 但仍有后续事件；这不会丢数据，
  因为 `nextCursor` 照常前进，下一轮轮询就会取到。**判断是否拉完请以 `nextCursor` 是否变化为准，
  不要只看条数。**
- 没有新事件时返回空数组，`nextCursor` 保持不变。
- 建议轮询间隔 30~60 秒。

### 鉴权说明（重要）

该接口**不走**管理员鉴权，只认 `ALERT_BOT_PULL_TOKEN`，使用恒定时间比较。

原因：server-ssl 默认 `AUTH_ENABLED=false`，此时管理员鉴权对所有访问者放行；而本接口的载荷
包含 `host`、`port` 和探测错误原文，属于不应公开的内部信息。因此它必须有自己的独立令牌。
后续开发**不得**把这个接口改成复用 `isAuthorizedMutation()`。

未配置令牌时接口返回 `404` 而不是 `401`，避免向未授权访问者暴露该功能是否存在。

## 接收端实现建议

1. **先去重再推送**：用 `id` 做去重键落 Redis，**必须带 24 小时 TTL**，不能永久落库。
   推送与拉取同时开启时这一步是必需的。理由见上面的 [`id` 的去重语义](#id-的去重语义)。
2. **按 `severity` 映射样式**：`critical` 红、`warning` 橙、`recovery` 绿、`info` 灰。
3. **路由群聊**：优先用 `target.tag`（server-ssl 侧的业务分组）。但 `kind=host` 没有 `target`，
   取不到时要回落到 `node.region` / `node.name`，否则主机告警会因为读不到 `target` 而渲染成空卡片。
4. **`action=resolved` 可考虑合并**：在原消息上更新而不是再发一条。合并键按 `kind` 取：
   `kind=host` 用 `hostAlertId`，其余用 `incidentId`。两个都为 `null` 时不要合并。
5. **不要把载荷原样转发到公开频道**：`body`、`host` 与 `node.name` 含内部主机名与错误详情。
6. **收到未知 `kind`/`action` 时降级展示 `title` + `body`**，不要报错丢弃——新类型会持续增加。
   `host` 就是 v1 契约发布后新增的 `kind`，后续还会有。

## 排查

- 推送没到时，管理员可通过 `GET /api/admin/alerts?channel=bot` 查看事件编号、通知类型、
  错误摘要、尝试次数和最早重试时间（如适用）。
- 签名校验失败：99% 是接收端用了解析后重新序列化的 body。
- 拉取返回 404：`ALERT_BOT_PULL_TOKEN` 没配置，或 Web 容器没重建（环境变量变更后需要
  `docker compose up -d --build`）。
- 拉不到新事件：确认目标的告警开关没被关闭，也不在静默时段或维护窗口内——被抑制的通知
  不会进入事件流。
