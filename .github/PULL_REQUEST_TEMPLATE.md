## 变更摘要

<!-- 简要说明本次 PR 解决的问题或新增的能力，关联 Issue 请写 Closes #编号 -->

## 变更类型

- [ ] 🐛 Bug 修复（Bug fix，附回归测试）
- [ ] ✨ 新功能（Feature，已同步更新文档与测试）
- [ ] 🔒 安全加固（Security hardening）
- [ ] 📝 文档或开源治理改进（Documentation / chore）
- [ ] ♻️ 代码重构或性能优化（Refactor / perf，不改变外部行为）

## 提交前自查清单

- [ ] 本地已通过 `npm run typecheck`、`npm run lint`、`npm test` 和 `npm run build`（如涉及 `services/feishu-gateway`，已通过其目录下的 `npm run check`）
- [ ] **敏感信息检查**：确认提交的代码、测试与文档中**不含**任何真实 Token、Webhook URL、密钥、私人邮箱或真实内网 IP
- [ ] **主题兼容（如涉及前端样式）**：未使用硬编码十六进制颜色或 `dark:` 变体；新增色阶已在 `:root` 与 `:root[data-theme="light"]` 双块同步补齐
- [ ] **数据库与契约兼容（如涉及数据层/通知/管理接口）**：迁移 SQL 幂等且兼容存量库升级；管理类 API 均经过 `isAuthorizedMutation`；未破坏对外通知载荷向后兼容性
- [ ] 已同步更新 `README.md`、`.env.example` 或 `docs/` 下的相关说明（如适用）
