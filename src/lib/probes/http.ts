import http from "node:http";
import https from "node:https";
import { errorText } from "@/lib/errors";
import { classifyProbeError } from "./probe-error";
import type { PingOutcome } from "./tcp";

export interface HttpCheckOptions {
  method?: "GET" | "HEAD";
  expectedStatusMin?: number;
  expectedStatusMax?: number;
  hostHeader?: string;
}

interface ResponseHeaders {
  status: number;
  location?: string;
}

function requestHeaders(
  url: URL,
  timeoutMs: number,
  options: HttpCheckOptions,
): Promise<ResponseHeaders> {
  return new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const req = client.request(
      url,
      {
        method: options.method ?? "GET",
        headers: options.hostHeader ? { Host: options.hostHeader } : undefined,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = res.headers.location;
        // 监控只需要响应头；中止响应体，避免大文件/流式响应长期占用连接。
        res.destroy();
        resolve({ status, location });
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}

/** HTTP(S) 探测：收到响应头后按目标配置的状态码范围判定。 */
export async function httpCheck(
  url: string,
  timeoutMs = 3000,
  options: HttpCheckOptions = {},
): Promise<PingOutcome> {
  const expectedStatusMin = options.expectedStatusMin ?? 200;
  const expectedStatusMax = options.expectedStatusMax ?? 399;
  const start = Date.now();
  try {
    let currentUrl = new URL(url);
    let status = 0;
    for (let redirects = 0; redirects <= 5; redirects += 1) {
      const remainingMs = timeoutMs - (Date.now() - start);
      if (remainingMs <= 0) throw new Error("timeout");
      const response = await requestHeaders(currentUrl, remainingMs, options);
      status = response.status;
      const isRedirect = [301, 302, 303, 307, 308].includes(status);
      if (!isRedirect || !response.location) break;
      if (redirects === 5) throw new Error("HTTP 重定向次数超过 5 次");
      currentUrl = new URL(response.location, currentUrl);
    }
    const latencyMs = Date.now() - start;
    if (status >= expectedStatusMin && status <= expectedStatusMax) {
      return { ok: true, latencyMs };
    }
    return {
      ok: false,
      latencyMs,
      error: `HTTP ${status}（期望 ${expectedStatusMin}-${expectedStatusMax}）`,
      errorKind: "http_status",
    };
  } catch (err) {
    const error = errorText(err);
    return { ok: false, latencyMs: null, error, errorKind: classifyProbeError(error) };
  }
}
