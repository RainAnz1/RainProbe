# 告警渠道、重试与 Webhook 签名

## 渠道配置

告警渠道仍通过 `.env` 管理，避免把 Telegram Token、SMTP 密码或 Webhook 地址写入数据库。
配置变更后需要重建 Web 与 worker：

```bash
GIT_COMMIT=$(git rev-parse --short HEAD) docker compose up -d --build
```

- Telegram：同时设置 `ALERT_TELEGRAM_BOT_TOKEN` 和 `ALERT_TELEGRAM_CHAT_ID`。
- 邮件：至少设置 `ALERT_SMTP_HOST` 以及 `ALERT_SMTP_TO`；未设置收件人时会回退到 `ALERT_SMTP_USER`。
- Webhook：设置 HTTP(S) `ALERT_WEBHOOK_URL`；推荐同时设置强随机 `ALERT_WEBHOOK_SECRET`。

管理员登录后可打开 `/alerts` 查看配置是否完整，并对单个可用渠道发送测试通知。接口只返回
“已配置/可用”状态，不会返回任何令牌、密码、地址或收件人。

## 独立去重与失败退避

每个事件的每个渠道独立去重。Telegram 发送成功不会让失败的邮件或 Webhook 停止重试。
失败记录会保存错误、尝试次数和最早重试时间，退避间隔依次为 1 分钟、5 分钟、15 分钟、
1 小时，之后最多 6 小时。到达最早重试时间后，由产生该告警的下一次调度任务继续尝试。

发送记录默认保留 90 天，可在 `/alerts` 查看最近 100 条。测试通知也会写入记录。

## 每目标规则、静默与维护

新增或编辑目标时可以设置：

- 告警总开关，以及宕机/恢复、SSL、被墙辅助检查三个事件类型开关。
- 每日静默开始和结束时间。时间按容器 `TZ` 计算，支持例如 `22:00 → 07:00` 的跨午夜区间。
- 一次性维护窗口结束时间，到期后自动恢复通知。

静默和维护只抑制外部通知，不停止探测，也不隐藏或删除故障事件。因此维护窗口内仍能回看真实状态；
窗口结束时如果故障仍在持续，下一次对应调度会正常发送告警。恢复事件如果发生在静默或维护窗口内，
会被静默处理，不在窗口结束后补发过时的恢复消息。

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
