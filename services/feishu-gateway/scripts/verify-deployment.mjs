import { readFile } from "node:fs/promises";

const SAFE_ROUTE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));

function redact(message) {
  return String(message)
    .replace(/https?:\/\/\S+/gi, "[REDACTED]")
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .slice(0, 500);
}

function timeoutMilliseconds() {
  const raw = process.env.VERIFY_TIMEOUT_MS?.trim() || "5000";
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 100 || value > 60_000) {
    throw new Error("VERIFY_TIMEOUT_MS 必须是 100-60000 的整数");
  }
  return value;
}

function deploymentBaseUrl() {
  let url;
  try {
    url = new URL(process.env.REMINDER_BASE_URL?.trim() || process.argv[2] || "http://127.0.0.1:3100");
  } catch {
    throw new Error("REMINDER_BASE_URL 不是合法 URL");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("REMINDER_BASE_URL 必须是不含用户凭据的 HTTP(S) URL");
  }
  return url;
}

async function request(path, init = {}) {
  const response = await fetch(new URL(path, deploymentBaseUrl()), {
    ...init,
    signal: AbortSignal.timeout(timeoutMilliseconds()),
  });
  return response;
}

function requireStatus(response, expected, stage) {
  if (response.status !== expected) throw new Error(`${stage} 返回 HTTP ${response.status}`);
}

async function jsonBody(response, stage) {
  try {
    return await response.json();
  } catch {
    throw new Error(`${stage} 响应不是合法 JSON`);
  }
}

async function verify() {
  const liveResponse = await request("/health/live");
  requireStatus(liveResponse, 200, "liveness");
  const live = await jsonBody(liveResponse, "liveness");
  if (live.status !== "ok" || live.version !== packageJson.version) {
    throw new Error("liveness 状态或版本与本地包不一致");
  }
  console.log(`[ok] liveness v${live.version}`);

  const readyResponse = await request("/health/ready");
  requireStatus(readyResponse, 200, "readiness");
  const ready = await jsonBody(readyResponse, "readiness");
  if (ready.status !== "ready" || ready.feishu !== "configured") {
    throw new Error("readiness 未确认飞书配置就绪");
  }
  console.log("[ok] readiness");

  const metricsToken = process.env.METRICS_API_TOKEN?.trim();
  if (metricsToken) {
    const metricsResponse = await request("/metrics", {
      headers: { Authorization: `Bearer ${metricsToken}` },
    });
    requireStatus(metricsResponse, 200, "metrics");
    const metrics = await metricsResponse.text();
    for (const metric of [
      "server_reminder_feishu_uptime_seconds",
      "server_reminder_feishu_deliveries_total",
      "server_reminder_feishu_feishu_requests_total",
      "server_reminder_feishu_feishu_request_duration_seconds_bucket",
      "server_reminder_feishu_circuit_open_routes",
    ]) {
      if (!metrics.includes(metric)) throw new Error(`metrics 缺少 ${metric}`);
    }
    console.log("[ok] protected metrics");
  } else {
    console.log("[skip] metrics（未提供 METRICS_API_TOKEN）");
  }

  if (process.env.RUN_TEST_DELIVERY === "true") {
    const testToken = process.env.TEST_API_TOKEN?.trim();
    if (!testToken) throw new Error("RUN_TEST_DELIVERY=true 时必须提供 TEST_API_TOKEN");
    const route = process.env.TEST_ROUTE?.trim() || "default";
    if (route !== "default" && !SAFE_ROUTE_ID.test(route)) throw new Error("TEST_ROUTE 不是有效路由标识符");
    const testResponse = await request("/api/v1/admin/test-delivery", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${testToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(route === "default" ? {} : { route }),
    });
    requireStatus(testResponse, 200, "test delivery");
    console.log("[ok] fixed test delivery");
  } else {
    console.log("[skip] test delivery（需要显式设置 RUN_TEST_DELIVERY=true）");
  }
}

try {
  await verify();
  console.log("deployment verification: passed");
} catch (error) {
  const message = error instanceof Error ? error.message : "未知错误";
  console.error(`deployment verification: failed: ${redact(message)}`);
  process.exitCode = 1;
}
