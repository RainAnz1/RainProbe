/**
 * 提取完整错误信息（展开最多三层 cause 链）。Node 的 fetch 失败时 message 只是
 * "fetch failed"，真正原因（ECONNREFUSED / ETIMEDOUT 等）在 cause 链上，必须展开。
 */
export function errorText(err: unknown): string {
  const parts: string[] = [];
  let cur: unknown = err;
  for (let depth = 0; depth < 3; depth++) {
    if (!(cur instanceof Error)) break;
    parts.push(cur.message);
    cur = (cur as { cause?: unknown }).cause;
  }
  if (parts.length === 0) return String(err);
  return parts.join(" (") + ")".repeat(parts.length - 1);
}
