# 开发说明

## 项目定位

本项目接收 `server-ssl` 的签名 Webhook，校验来源后转发为飞书群机器人消息卡片。
告警判定、去重与失败退避由上游 `server-ssl` 负责；本项目只有在飞书业务响应成功时才返回 200。

## 约束

- Node.js 版本不得低于 22。
- 必须使用原始请求体校验 HMAC，不能先解析再序列化。
- 任何日志、错误响应和测试快照不得包含 Webhook URL 或签名密钥。
- 请求飞书必须设置超时，并同时校验 HTTP 状态和飞书业务码。
- 修改请求契约时必须保持与 `server-ssl` 当前 `{title, body, ts}` 载荷兼容。
- 新增功能需要同步更新 README、环境变量示例和相关测试。

## 验证

```bash
npm ci
npm run check
docker build -t server-reminder-feishu:test .
docker compose config -q
```

