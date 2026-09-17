# 开发说明

## 项目定位

本项目接收 `server-ssl` 及通用告警源的签名 Webhook，校验来源后转发为飞书群机器人消息卡片。
告警判定、去重与失败退避由上游 `server-ssl` 负责；本项目只有在飞书业务响应成功时才返回 200。

## 约束

- Node.js 版本不得低于 22。
- 必须使用原始请求体校验 HMAC，不能先解析再序列化。
- 任何日志、错误响应和测试快照不得包含 Webhook URL 或签名密钥。
- 请求飞书必须设置超时，并同时校验 HTTP 状态和飞书业务码。
- 修改请求契约时必须保持与 `server-ssl` 当前 `{title, body, ts}` 载荷兼容。
- 通用入口必须保持默认关闭；只有配置 `GENERIC_WEBHOOK_SECRET` 或来源专用配置后才可访问。
- 来源专用入口必须先按 URL 中的来源选择密钥，验签后还要确认载荷 `source` 与路径一致。
- Alertmanager 适配器使用来源专用 Bearer Token；生产部署必须通过 HTTPS，不能记录 Authorization。
- Alertmanager 短期去重不能永久压制其 `repeat_interval`，应使用独立的有限窗口。
- Grafana 适配器必须按官方规则校验原始请求体 HMAC：`timestamp + ":" + body`，并检查时间戳新鲜度。
- Grafana 载荷中的链接只允许 HTTP(S)，不得把其他协议写入飞书卡片。
- Sentry 适配器必须使用原始请求体校验 `Sentry-Hook-Signature` HMAC-SHA256，并只接受告警类资源。
- Sentry 卡片不得复制 Actor 或用户个人信息；载荷链接只允许 HTTP(S)，重试使用独立的有限去重窗口。
- 多机器人路由配置不得通过健康接口、日志或错误响应泄露地址和密钥，只能公开数量。
- 通用入口的幂等键由 `source` 与 `id` 共同组成，失败投递不得写入成功缓存。
- 生产环境幂等状态保存在 Node.js 内置 SQLite 中；结构调整必须兼容已有 `reminder.db`。
- 不得在数据库中保存 Webhook URL、共享密钥或完整告警正文。
- 投递历史只能保存脱敏元数据和不可逆事件摘要；管理接口默认关闭并使用独立 Bearer Token。
- 历史记录失败不得改变已经成功的飞书投递响应，避免上游重试造成重复通知。
- 来源限流必须在鉴权和载荷校验后执行，只限制实际投递；幂等重复不消耗额度。
- 指标端点默认关闭并使用独立 Bearer Token；指标标签不得包含来源名、路由或用户输入。
- 进程退出必须先进入 draining 状态拒绝新投递，再等待在途请求；关闭期限不得超过容器停止宽限期。
- V1 稳定接口必须与 `docs/openapi.json` 一致；1.x 不得破坏已有路径、签名算法、必填字段或响应语义。
- 测试投递接口必须默认关闭、使用独立令牌和每路由冷却；消息内容固定，不接受调用方自定义文本。
- Webhook 密钥轮换只允许当前密钥加一把临时旧密钥；旧密钥不得单独启用入口或出现在响应、日志与健康状态中。
- 新增功能需要同步更新 README、环境变量示例和相关测试。

## 验证

```bash
npm ci
npm run check
docker build -t server-reminder-feishu:test .
docker compose config -q
```
