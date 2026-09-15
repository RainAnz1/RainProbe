import { config } from "./config";
import { mapWithConcurrency } from "@/lib/concurrency";
import { buildHttpProbeUrl, retryProbe } from "@/lib/probes/dispatch";
import { tcpPing } from "@/lib/probes/tcp";
import { httpCheck } from "@/lib/probes/http";
import { icmpPing } from "@/lib/probes/icmp";
import { classifyGfw, type GfwItem } from "@/lib/probes/classify";
import { classifyProbeError } from "@/lib/probes/probe-error";
import { createHostMetricsCollector } from "@/lib/host/metrics";
import type { PingOutcome } from "@/lib/probes/tcp";

interface ProbeTask {
  targetId: number;
  host: string;
  port: number;
  checkMethod: string;
  httpScheme: string;
  httpPath: string;
  httpMethod: string;
  httpHostHeader: string;
  expectedStatusMin: number;
  expectedStatusMax: number;
  timeoutMs: number;
  retries: number;
}

let tasks: ProbeTask[] = [];
let backoffMs = 0;
const MAX_BACKOFF = 300_000;

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const url = `${config.serverUrl.replace(/\/$/, "")}${path}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
      ...(init?.headers as Record<string, string>),
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`API ${path} → ${res.status}: ${text}`);
  }
  return res.json() as Promise<T>;
}

async function fetchTasks(): Promise<void> {
  const data = await apiFetch<{ tasks: ProbeTask[]; serverTime: number }>("/api/agent/tasks");
  tasks = data.tasks;
  const drift = Math.abs(Math.floor(Date.now() / 1000) - data.serverTime);
  if (drift > 30) {
    console.warn(`[agent] 时钟偏移 ${drift}s，建议同步 NTP`);
  }
  console.log(`[agent] 获取 ${tasks.length} 个探测任务`);
}

function probeForTask(task: ProbeTask): () => Promise<PingOutcome> {
  const { host, port, checkMethod, timeoutMs } = task;
  switch (checkMethod) {
    case "http": {
      const url = buildHttpProbeUrl(host, port, task.httpScheme as "auto" | "http" | "https", task.httpPath);
      return () =>
        httpCheck(url, timeoutMs, {
          method: task.httpMethod as "GET" | "HEAD",
          hostHeader: task.httpHostHeader || undefined,
          expectedStatusMin: task.expectedStatusMin,
          expectedStatusMax: task.expectedStatusMax,
        });
    }
    case "icmp":
      return () => icmpPing(host, Math.ceil(timeoutMs / 1000));
    default:
      return () => tcpPing(host, port, timeoutMs);
  }
}

async function runProbes(): Promise<void> {
  if (tasks.length === 0) return;

  const results: Array<{
    targetId: number;
    method: string;
    ok: boolean;
    latencyMs: number | null;
    error: string | null;
    errorKind: string | null;
    agentTs: number;
  }> = [];

  await mapWithConcurrency(tasks, config.concurrency, async (task) => {
    const now = Math.floor(Date.now() / 1000);
    let outcome: PingOutcome;
    try {
      outcome = await retryProbe(probeForTask(task), task.retries);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      outcome = { ok: false, latencyMs: null, error, errorKind: classifyProbeError(error) };
    }
    results.push({
      targetId: task.targetId,
      method: task.checkMethod,
      ok: outcome.ok,
      latencyMs: outcome.latencyMs,
      error: outcome.error ?? null,
      errorKind: outcome.ok ? null : (outcome.errorKind ?? classifyProbeError(outcome.error) ?? null),
      agentTs: now,
    });
  });

  const data = await apiFetch<{ accepted: number; rejected: number }>(
    "/api/agent/results",
    { method: "POST", body: JSON.stringify({ results }) },
  );

  const ok = results.filter((r) => r.ok).length;
  console.log(
    `[agent] 探测 ${results.length} 目标（${ok} 成功），上报 accepted=${data.accepted} rejected=${data.rejected}`,
  );
}

async function runGfwChecks(): Promise<void> {
  if (tasks.length === 0) return;

  const results: Array<{
    targetId: number;
    verdict: string;
    evidence: GfwItem[];
    agentTs: number;
  }> = [];

  await mapWithConcurrency(tasks, 4, async (task) => {
    const items: GfwItem[] = [];
    const push = (name: string, p: Promise<PingOutcome>) =>
      p.then((r) => {
        items.push({ name, ok: r.ok, latencyMs: r.latencyMs, error: r.error ?? null });
      });

    await Promise.allSettled([
      push("tcp:80", tcpPing(task.host, 80)),
      push("tcp:443", tcpPing(task.host, 443)),
      push("http", httpCheck(buildHttpProbeUrl(task.host, 80, "http", "/"))),
      push("https", httpCheck(buildHttpProbeUrl(task.host, 443, "https", "/"))),
      push("icmp", icmpPing(task.host)),
    ]);

    results.push({
      targetId: task.targetId,
      verdict: classifyGfw(items),
      evidence: items,
      agentTs: Math.floor(Date.now() / 1000),
    });
  });

  const data = await apiFetch<{ accepted: number; rejected: number }>(
    "/api/agent/gfw-results",
    { method: "POST", body: JSON.stringify({ results }) },
  );
  console.log(`[agent] GFW 检测 ${results.length} 目标，上报 accepted=${data.accepted} rejected=${data.rejected}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 主机指标采集器是模块级单例：CPU 与网速靠两次采样的增量算出来，
 * 每轮新建采集器会让这两项永远是 null。
 */
const hostCollector = createHostMetricsCollector();
let hostPrimed = false;

async function reportHostMetrics(): Promise<void> {
  const sample = await hostCollector.sample();
  if (!hostPrimed) {
    // 第一份样本只用来播种增量基线，不上报：它的 CPU 和网速必然是 null，
    // 报上去只会在图上留一个空洞。下一轮就是完整数据。
    hostPrimed = true;
    console.log("[agent] 主机指标采集器已预热，下一周期开始上报");
    return;
  }
  const data = await apiFetch<{ accepted: number; rejected: number; reason?: string }>(
    "/api/agent/host-metrics",
    { method: "POST", body: JSON.stringify({ sample: { ...sample, agentTs: Math.floor(Date.now() / 1000) } }) },
  );
  if (data.rejected > 0) {
    console.warn(`[agent] 主机指标被拒收：${data.reason ?? "unknown"}`);
  }
}

async function safeRun(label: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    backoffMs = 0;
  } catch (err) {
    backoffMs = backoffMs === 0 ? 30_000 : Math.min(backoffMs * 2, MAX_BACKOFF);
    console.error(`[agent] ${label} 失败（${backoffMs / 1000}s 后重试）:`, err instanceof Error ? err.message : err);
    await sleep(backoffMs);
  }
}

async function main(): Promise<void> {
  console.log(`[agent] 启动 → ${config.serverUrl}`);
  console.log(
    `[agent] 探测间隔 ${config.probeIntervalSec}s / GFW 间隔 ${config.gfwIntervalSec}s / 任务刷新 ${config.taskRefreshSec}s`,
  );
  console.log(
    config.hostMetricsEnabled
      ? `[agent] 主机指标上报已开启，间隔 ${config.hostMetricsIntervalSec}s`
      : "[agent] 主机指标上报已关闭（AGENT_HOST_METRICS=false）",
  );

  await safeRun("fetch-tasks", fetchTasks);

  let lastProbe = 0;
  let lastGfw = 0;
  let lastHost = 0;
  let lastRefresh = Date.now();

  while (true) {
    const now = Date.now();

    if (now - lastRefresh >= config.taskRefreshSec * 1000) {
      await safeRun("fetch-tasks", fetchTasks);
      lastRefresh = Date.now();
    }

    if (now - lastProbe >= config.probeIntervalSec * 1000) {
      await safeRun("probe", runProbes);
      lastProbe = Date.now();
    }

    if (now - lastGfw >= config.gfwIntervalSec * 1000) {
      await safeRun("gfw", runGfwChecks);
      lastGfw = Date.now();
    }

    if (
      config.hostMetricsEnabled &&
      now - lastHost >= config.hostMetricsIntervalSec * 1000
    ) {
      await safeRun("host-metrics", reportHostMetrics);
      lastHost = Date.now();
    }

    await sleep(5000);
  }
}

main().catch((err) => {
  console.error("[agent] 启动失败:", err);
  process.exit(1);
});

function shutdown() {
  console.log("[agent] 收到终止信号，退出");
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
