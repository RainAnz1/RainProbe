# Changelog

## 1.2.0 - 2026-09-17

- server-ssl 和根通用入口支持当前密钥与一把临时旧密钥并行验签。
- 来源专用入口、Alertmanager、Grafana 和 Sentry 支持来源级 `previousSecret` 平滑轮换。
- 拒绝过短、与当前值相同或缺少当前密钥的旧密钥配置，且不公开密钥命中状态。

## 1.1.0 - 2026-09-16

- 新增默认关闭的受保护测试投递接口，可验证默认或命名飞书路由。
- 测试消息使用固定内容、独立管理员令牌和每路由冷却，防止接口被滥用为任意消息发送器。
- 测试结果进入脱敏历史和固定标签指标，不公开路由名、机器人地址或凭据。

## 1.0.0 - 2026-09-16

- 提供与 `server-ssl` 兼容的签名 Webhook 和明确的飞书成功响应语义。
- 提供通用、Alertmanager、Grafana Alerting 和 Sentry 告警适配器。
- 支持来源隔离、多飞书机器人路由、SQLite 幂等及脱敏投递历史。
- 提供来源限流、受保护的 Prometheus 指标、liveness/readiness 和优雅停机。
- 提供 Docker Compose、OpenAPI 稳定契约、生产升级及备份恢复手册。
