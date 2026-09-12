/**
 * 提取完整错误信息。Node 的 fetch 失败时 message 只是 "fetch failed"，
 * 真正原因（ECONNREFUSED / ETIMEDOUT 等）在 cause 链上，必须展开。
 */
export function errorText(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as { cause?: unknown }).cause;
    const causeText =
      cause === undefined ? "" : cause instanceof Error ? cause.message : String(cause);
    return causeText ? `${err.message} (${causeText})` : err.message;
  }
  return String(err);
}
