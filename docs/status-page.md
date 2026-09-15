# 公开状态页

`/status` 是面向组织外访问者的只读状态页，`/api/status` 是它的 JSON 版本。两者都不需要鉴权，
即使 `AUTH_ENABLED=true` 也一样开放。

## 设计边界

状态页只回答「能不能用」，不回答「部署在哪里、为什么坏了」。公开载荷里**只有**：

| 字段 | 说明 |
| --- | --- |
| `name` | `public_name`，留空时回退到目标名称 |
| `status` | `up` / `degraded` / `down` / `pending` |
| `uptime` | 最近 30 天可用率，无数据时为 `null` |
| `days[]` | 逐日 `{date, okCount, total, uptime}`，固定按 UTC+8 分桶 |
| `openSince` | 当前未恢复事件的开始时间，没有则为 `null` |

**不会**出现 host、port、证书指纹、证书链、探测错误原文，以及事件 `summary`。
事件 `summary` 由探测的 `lastError` 拼装，包含主机名和错误详情，属于内部信息。

`tests/status-page.test.ts` 用真实数据库断言这些字段不会泄露。新增公开字段时必须同步扩展该断言。

## 公开一个目标

目标默认不公开。在管理端编辑目标 → 「公开状态页」区块：

1. 勾选「在公开状态页展示」。
2. 可选填写「对外名称」，用于隐藏内部命名（如把 `香港 VPS-03` 对外显示为 `亚太节点`）。

已停用（`enabled = false`）的目标即使勾选了公开也不会出现在状态页上。
历史数据库升级到 v9 后，所有已有目标保持不公开，必须逐个显式打开。

## 整体状态

页面顶部横幅由各条目状态汇总，`pending`（还没有任何探测结果）不参与判断：

| 条件 | 横幅 |
| --- | --- |
| 没有任何非 pending 条目 | 暂无监控数据 |
| 全部 `down` | 服务大范围中断 |
| 存在 `down` 或 `degraded` | 部分服务异常 |
| 其余 | 所有服务运行正常 |

逐日可用率条的配色：≥ 99.9% 绿色，≥ 95% 琥珀色，其余红色；当天没有探测数据时显示灰色空档，
不会伪装成正常。

窗口固定 30 天，与原始探测数据的保留周期一致；再长的窗口只会是大片空档。

## 维护公告

`/announcements` 管理公告，生效期内的公告会显示在状态页顶部，按「故障 → 维护 → 公告」排序。

- 未勾选「已发布」的公告是草稿，任何时间都不对外展示。
- 「生效时间」留空表示立即生效；「结束时间」留空表示长期展示，到期后自动下线。
- 正文会**原样**展示给公开访问者，不要写入主机名、内网地址或凭据。

## 配置

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `STATUS_PAGE_ENABLED` | `true` | 设为 `false` 时 `/status` 和 `/api/status` 都返回 404 |
| `STATUS_PAGE_TITLE` | `服务状态` | 页面标题，也是 `<title>`（不套用管理界面的模板后缀） |
| `STATUS_PAGE_DESCRIPTION` | 空 | 副标题，留空不显示 |

状态页带 `robots: noindex, nofollow`，并且响应头是 `Cache-Control: no-store`，页面每 60 秒自动刷新。

## API

```bash
curl -fsS http://127.0.0.1/api/status
```

```json
{
  "title": "服务状态",
  "description": "",
  "generatedAt": 1789574400,
  "overall": "operational",
  "windowDays": 30,
  "entries": [
    { "id": 1, "name": "亚太节点", "status": "up", "uptime": 99.9, "days": [], "openSince": null }
  ],
  "announcements": []
}
```

管理端公告接口（经过 `isAuthorizedMutation`）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/admin/announcements` | 列出全部公告，含草稿和已过期 |
| `POST` | `/api/admin/announcements` | 新建公告 |
| `PATCH` | `/api/admin/announcements/{id}` | 修改公告 |
| `DELETE` | `/api/admin/announcements/{id}` | 删除公告 |
