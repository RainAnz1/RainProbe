import { errorText } from "@/lib/errors";
import type { PingOutcome } from "./tcp";

/** HTTP(S) 探测：收到响应头即成功，2xx/3xx 视为正常 */
export async function httpCheck(url: string, timeoutMs = 3000): Promise<PingOutcome> {
  const start = Date.now();
  try {
    const res = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latencyMs = Date.now() - start;
    if (res.status < 400) {
      return { ok: true, latencyMs };
    }
    return { ok: false, latencyMs, error: `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, latencyMs: null, error: errorText(err) };
  }
}
