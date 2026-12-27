import type { MonitoringStatus, TargetWithStatus } from "@/lib/queries";
import { httpStatusFamily } from "@/lib/probes/probe-error";
import { certificateAttentionLabel } from "@/lib/ssl-status";
import { formatProbeAddress } from "@/lib/target-address";

export type StatusFilter = "all" | "certificate" | "4xx" | "5xx" | MonitoringStatus;

type FilterRow = Pick<TargetWithStatus, "monitoringStatus" | "lastHttpStatus" | "sslStatus" | "sslDaysLeft" | "tags"> & {
  target: Pick<TargetWithStatus["target"], "name" | "host" | "port" | "checkMethod" | "httpHostHeader" | "enabled" | "sslMonitor">;
};

/** 搜索、状态和标签共用同一范围，供列表、批量操作和导出使用。 */
export function targetFilter(search: string, status: StatusFilter, tagIds: ReadonlySet<number>) {
  const q = search.trim().toLowerCase();
  // 新增的地址匹配区分 :80 和 :8080，不拆分裸 IPv6。原有名称、主机与标签仍按子串搜索。
  const endpoint = /^(\[[^\]]+\]|[^:\s]+):(\d+)$/.exec(q);
  return (row: FilterRow) => {
    if (status === "certificate") {
      if (!certificateAttentionLabel(row)) return false;
    } else if (status === "4xx" || status === "5xx") {
      if (row.monitoringStatus !== "down" || row.lastHttpStatus == null || httpStatusFamily(row.lastHttpStatus) !== status) return false;
    } else if (status !== "all" && row.monitoringStatus !== status) return false;
    if (tagIds.size && !row.tags.some((tag) => tagIds.has(tag.id))) return false;
    if (!q) return true;

    const { target, tags } = row;
    const text = `${target.name} ${target.host} ${tags.map((tag) => tag.name).join(" ")}`;
    if (text.toLowerCase().includes(q)) return true;
    const header = target.checkMethod === "http" || target.sslMonitor ? target.httpHostHeader.toLowerCase() : "";
    if (!endpoint) return header.includes(q) || formatProbeAddress(target).toLowerCase().includes(q);
    if (header === q) return true;
    if (Number(endpoint[2]) !== target.port || (target.checkMethod === "icmp" && !target.sslMonitor)) return false;
    return endpoint[1].replace(/^\[|\]$/g, "") === target.host.toLowerCase() || endpoint[1] === header;
  };
}
