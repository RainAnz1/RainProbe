# 告警渠道、重试与 Webhook 签名

## 渠道配置

Telegram、邮件、通用 Webhook 和外部通知机器人通过 `.env` 管理。修改环境变量后需要重建 Web 与 worker：

```bash
GIT_COMMIT=$(git rev-parse --short HEAD) docker compose up -d --build
```

- Telegram：同时设置 `ALERT_TELEGRAM_BOT_TOKEN` 和 `ALERT_TELEGRAM_CHAT_ID`。
- 邮件：至少设置 `ALERT_SMTP_HOST` 以及 `ALERT_SMTP_TO`；未设置收件人时会回退到 `ALERT_SMTP_USER`。
- Webhook：设置 HTTP(S) `ALERT_WEBHOOK_URL`；推荐同时设置强随机 `ALERT_WEBHOOK_SECRET`。
- 飞书：在面板「告警设置」中保存并发送测试通知。也可通过环境变量配置，见下文。
- 通知机器人（`bot`）：设置 `ALERT_BOT_URL` 把结构化载荷推送给外部机器人项目，详见
  [外部通知机器人对接](integrations.md)。

渠道状态与最近 100 条发送记录通过 `GET /api/admin/alerts` 查询，`POST /api/admin/alerts`
可对单个可用渠道发送测试通知。接口只返回「已配置/可用」状态，不会返回任何令牌、密码、
地址或收件人。

## 独立去重与失败退避

每个事件的每个渠道独立去重。Telegram 发送成功不会让失败的邮件或 Webhook 停止重试。
失败记录会保存错误、尝试次数和最早重试时间，退避间隔依次为 1 分钟、5 分钟、15 分钟、
1 小时，之后最多 6 小时。到达最早重试时间后，由产生该告警的下一次调度任务继续尝试。

发送记录默认保留 90 天，可通过 `GET /api/admin/alerts` 查看最近 100 条。测试通知也会写入记录。

## 每目标规则、静默与维护

新增或编辑目标时可以设置：

- 告警总开关，以及宕机/恢复、SSL、被墙辅助检查三个事件类型开关。
- 每日静默开始和结束时间。时间按容器 `TZ` 计算，支持例如 `22:00 → 07:00` 的跨午夜区间。
- 一次性维护窗口结束时间，到期后自动恢复通知。
- 持续故障升级通知开关，以及可选的升级阶梯覆盖。

静默和维护只抑制外部通知，不停止探测，也不隐藏或删除故障事件。因此维护窗口内仍能回看真实状态；
窗口结束时如果故障仍在持续，下一次对应调度会正常发送告警。恢复事件如果发生在静默或维护窗口内，
会被静默处理，不在窗口结束后补发过时的恢复消息。

## 持续故障升级通知

宕机（`down`）和疑似被墙（`gfw`）事件在未恢复期间会按故障时长升级通知，提醒持续未处理的故障。

### 升级阶梯

阶梯是一组严格递增的分钟数，最多 5 级，单级最长 7 天（10080 分钟）：

```bash
# 全局默认；不设置该变量时使用内置默认 30,120,360
ALERT_ESCALATION_STEPS=30,120,360
# 显式留空表示全局关闭升级通知
ALERT_ESCALATION_STEPS=
```

单个目标可以在目标表单里覆盖：

- 「升级阶梯」留空 → 使用上面的全局默认。
- 填写例如 `15,60,180` → 该目标使用自己的阶梯。
- 取消勾选「启用持续故障升级通知」→ 该目标不发送升级通知，其他告警不受影响。

历史数据里如果存在非法阶梯文本，会自动回退到全局默认，不会影响告警主流程。

### 触发规则

- 故障时长从事件的 `started_at` 起算，新建事件的当轮时长为 0，不会立刻升级。
- 每轮只通知**当前已跨过的最高等级**。如果故障在维护窗口或静默时段内跨过了多级，
  窗口结束后只补发最高一级，不会一次性补发一串过期的低等级通知。
- 升级通知同样经过目标告警规则：总开关、事件类型开关、维护窗口和静默时段都会照常抑制它。
- 升级通知发往全部已配置且就绪的渠道。
- 去重键为 `<kind>:escalate:<事件 id>:L<等级>`，因此复用既有的按渠道独立去重、失败退避和发送记录：
  同一等级成功后不再重复通知；全部渠道失败时会按退避阶梯在后续每轮自动重试，并可在 `GET /api/admin/alerts` 的发送记录中追踪。

SSL 证书告警不使用时长阶梯：它本身已按剩余天数分为 30/14/7/3/1 天档位，这个档位就是它的升级阶梯。

## Webhook 请求与签名

Webhook 请求体为：

```json
{"title":"告警标题","body":"告警正文","ts":1700000000}
```

设置 `ALERT_WEBHOOK_SECRET` 后会增加两个请求头：

```text
X-Server-SSL-Timestamp: 1700000000
X-Server-SSL-Signature: sha256=<64 位十六进制 HMAC>
```

签名内容是 `<timestamp>.<原始 JSON 请求体>`，算法为 HMAC-SHA256。接收端应使用原始请求体
计算签名，以恒定时间比较结果，并拒绝时间戳与当前时间相差过大的请求。Node.js 验证示例：

```js
const expected = createHmac("sha256", secret)
  .update(`${timestamp}.${rawBody}`)
  .digest("hex");
const valid = timingSafeEqual(Buffer.from(signature.slice(7), "hex"), Buffer.from(expected, "hex"));
```

## 飞书群自定义机器人

飞书渠道使用飞书群自定义机器人 Webhook，不需要创建飞书企业自建应用。

### 配置

1. 在飞书群添加自定义机器人并复制其 Webhook 地址。
2. 打开面板「告警设置」，粘贴地址。如果机器人启用了签名校验，同时填写签名密钥。
3. 保存后点击「发送测试通知」。确认群里收到测试卡片后，添加监控目标，并开启「监控 SSL 证书」和
   「SSL 证书」告警。后台每 5 分钟扫描新目标，此后每天 04:00 复查。

面板接受 `https://open.feishu.cn/open-apis/bot/v2/hook/<token>` 格式的地址。面板设置保存到 Web
与 worker 共用的 `DATA_DIR/feishu-settings.json`，文件权限为 `0600`，保存后即时生效。
自定义部署需让两者挂载同一数据目录。数据库下载备份不包含该文件，迁移到新机器时请妥善迁移文件，
或在新面板重新填入凭据。页面和 API 仅显示是否已配置及签名状态。

未保存面板设置时，读取以下环境变量。点击「清除面板设置」后会回退到这些变量。

- `ALERT_FEISHU_WEBHOOK_URL`：飞书群自定义机器人的 Webhook 地址（格式为
  `https://open.feishu.cn/open-apis/bot/v2/hook/<token>`）。地址本身包含凭据，请勿泄露。
- `ALERT_FEISHU_SECRET`（可选）：在飞书机器人安全设置中启用"签名校验"后生成的密钥。

`GET /api/admin/alerts/feishu` 读取配置状态，`PUT` 接收 `{ "url": "...", "secret": "..." }` 并保存，
`DELETE` 清除面板设置。留空或省略 `secret` 会以无签名方式发送。接口沿用现有管理授权。

### 消息格式

发送的消息使用飞书消息卡片（`msg_type: "interactive"`），包含红色标题栏、告警正文和底部时间标注。

### 签名

配置签名密钥后，请求 JSON 中会携带 `timestamp` 和 `sign` 字段。签名算法
严格遵循飞书开放平台规范：

1. 签名字符串 = `timestamp + "\n" + secret`
2. 以该字符串作为 HMAC-SHA256 密钥，对空字符串签名
3. 对签名结果进行 Base64 编码

### 成功判定

除检查 HTTP 状态码外，还会解析飞书 JSON 业务响应。以下情况均视为发送失败：

- HTTP 状态码非 200
- HTTP 200 但 `code` 非 0（如 `19021` 签名失败、`19001` 地址无效）
- 响应不是合法 JSON
- 请求超时（10 秒）或网络错误

错误摘要保存在发送记录中，但不含 Webhook 地址或密钥。

## 外部通知机器人

除上述四个内置渠道外，平台还提供一条结构化出口，供独立的机器人项目消费：`bot` 推送渠道
（`ALERT_BOT_URL`）和拉取接口 `GET /api/integrations/notifications`（`ALERT_BOT_PULL_TOKEN`）。
载荷含 `kind`/`action`/`severity`/`target` 等结构化字段和幂等键，完整契约见
[外部通知机器人对接](integrations.md)。
