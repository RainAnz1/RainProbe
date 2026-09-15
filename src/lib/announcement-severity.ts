/**
 * 公告类型枚举。
 *
 * 单独成文件是因为公告管理界面是客户端组件，而 `announcements.ts` 会引入 SQLite 连接，
 * 不能进入浏览器打包产物。
 */
export type AnnouncementSeverity = "info" | "maintenance" | "incident";

export const ANNOUNCEMENT_SEVERITIES: readonly AnnouncementSeverity[] = [
  "info",
  "maintenance",
  "incident",
] as const;

export const ANNOUNCEMENT_SEVERITY_LABEL: Record<AnnouncementSeverity, string> = {
  info: "公告",
  maintenance: "维护",
  incident: "故障",
};
