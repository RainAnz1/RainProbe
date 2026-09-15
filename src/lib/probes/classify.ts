export type GfwVerdict = "ok" | "server_down" | "suspected_blocked" | "confirmed_blocked" | "unknown";

export interface GfwItem {
  name: string;
  ok: boolean;
  latencyMs: number | null;
  error: string | null;
}

/**
 * 单探测点启发式判定：
 * - 任一探测成功 → ok
 * - 出现连接拒绝/重置 → 对端主机是活的（只是端口关闭），判 server_down
 * - 全部超时/不可达 → 疑似被墙（也可能是宕机，需要国内探测点才能确认）
 */
export function classifyGfw(items: readonly GfwItem[]): GfwVerdict {
  if (items.length === 0) return "unknown";
  if (items.some((i) => i.ok)) return "ok";
  const refused = items.some(
    (i) => i.error !== null && /refused|reset|ECONNRESET|ECONNREFUSED/i.test(i.error),
  );
  if (refused) return "server_down";
  const unreachable = items.every(
    (i) =>
      i.error !== null &&
      /timeout|timed out|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|fetch failed/i.test(i.error),
  );
  if (unreachable) return "suspected_blocked";
  return "unknown";
}

/** 解析 ping 输出中的延迟（兼容 Linux iputils 与 macOS BSD 两种格式） */
export function parseIcmpLatencyMs(stdout: string): number | null {
  const m = stdout.match(/time[=<]\s*([\d.]+)\s*ms/i);
  return m ? Math.round(parseFloat(m[1])) : null;
}

export interface NodeGfwResult {
  nodeId: string;
  region: string;
  verdict: GfwVerdict | string;
}

/**
 * 跨区域判定：
 * - CN 节点全部 blocked/suspected + 海外节点有 ok → confirmed_blocked
 * - CN 和海外都不可达 → server_down
 * - 全部 ok → ok
 * - 只有单区域 → 直接返回该区域的共识 verdict
 */
export function classifyGfwCrossRegion(results: readonly NodeGfwResult[]): GfwVerdict {
  if (results.length === 0) return "unknown";

  const cn = results.filter((r) => r.region === "cn");
  const overseas = results.filter((r) => r.region === "overseas");

  if (cn.length === 0 || overseas.length === 0) {
    const all = cn.length > 0 ? cn : overseas.length > 0 ? overseas : results;
    if (all.every((r) => r.verdict === "ok")) return "ok";
    if (all.every((r) => r.verdict === "suspected_blocked" || r.verdict === "confirmed_blocked"))
      return "suspected_blocked";
    if (all.every((r) => r.verdict === "server_down")) return "server_down";
    return "unknown";
  }

  const cnBlocked = cn.every(
    (r) => r.verdict === "suspected_blocked" || r.verdict === "confirmed_blocked",
  );
  const overseasOk = overseas.some((r) => r.verdict === "ok");
  const overseasDown = overseas.every(
    (r) => r.verdict === "suspected_blocked" || r.verdict === "confirmed_blocked" || r.verdict === "server_down",
  );

  if (cnBlocked && overseasOk) return "confirmed_blocked";
  if (cnBlocked && overseasDown) return "server_down";
  if (cn.every((r) => r.verdict === "ok") && overseas.every((r) => r.verdict === "ok")) return "ok";
  if (cn.some((r) => r.verdict === "suspected_blocked" || r.verdict === "confirmed_blocked"))
    return "suspected_blocked";
  return "unknown";
}

export const GFW_VERDICT_LABEL: Record<GfwVerdict, string> = {
  ok: "正常",
  server_down: "服务无响应",
  suspected_blocked: "疑似被墙",
  confirmed_blocked: "确认被墙",
  unknown: "未知",
};
