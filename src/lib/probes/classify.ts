export type GfwVerdict = "ok" | "server_down" | "suspected_blocked" | "unknown";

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

export const GFW_VERDICT_LABEL: Record<GfwVerdict, string> = {
  ok: "正常",
  server_down: "连接被拒绝或重置",
  suspected_blocked: "疑似被墙",
  unknown: "未知",
};
