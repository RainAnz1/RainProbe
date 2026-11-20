import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import test, { type TestContext } from "node:test";
import { SERVICE_VERSION } from "../src/version.js";

const execFileAsync = promisify(execFile);
const METRICS_TOKEN = "observability-metrics-token-at-least-32-bytes";
const TEST_TOKEN = "observability-test-token-at-least-32-bytes";

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

async function startVerificationTarget(
  t: TestContext,
  metricsStatus = 200,
): Promise<{ baseUrl: string; testRequests: Array<{ authorization?: string; body: string }> }> {
  const testRequests: Array<{ authorization?: string; body: string }> = [];
  const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    if (path === "/health/live") {
      json(response, { status: "ok", version: SERVICE_VERSION });
      return;
    }
    if (path === "/health/ready") {
      json(response, { status: "ready", version: SERVICE_VERSION, feishu: "configured" });
      return;
    }
    if (path === "/metrics") {
      response.statusCode = metricsStatus;
      response.end([
        "server_reminder_feishu_uptime_seconds 1",
        "server_reminder_feishu_deliveries_total{adapter=\"generic\",outcome=\"delivered\"} 1",
        "server_reminder_feishu_feishu_requests_total{outcome=\"success\"} 1",
        "server_reminder_feishu_feishu_request_duration_seconds_bucket{le=\"1\"} 1",
        "server_reminder_feishu_circuit_open_routes 0",
      ].join("\n"));
      return;
    }
    if (path === "/api/v1/admin/test-delivery") {
      const authorization = request.headers.authorization;
      testRequests.push({ ...(authorization ? { authorization } : {}), body: await readBody(request) });
      json(response, { ok: true, requestId: "00000000-0000-4000-8000-000000000001" });
      return;
    }
    response.statusCode = 404;
    response.end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const address = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${address.port}`, testRequests };
}

function json(response: ServerResponse, value: unknown): void {
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify(value));
}

test("Grafana 面板与 Prometheus 规则只引用固定低基数指标", async () => {
  const dashboard = JSON.parse(await readFile("observability/grafana-dashboard.json", "utf8")) as {
    title: string;
    panels: Array<{ targets?: Array<{ expr?: string }> }>;
  };
  assert.equal(dashboard.title, "server-reminder-feishu");
  assert.ok(dashboard.panels.length >= 8);
  const expressions = dashboard.panels.flatMap((panel) => panel.targets ?? [])
    .map((target) => target.expr ?? "")
    .join("\n");
  for (const metric of [
    "server_reminder_feishu_deliveries_total",
    "server_reminder_feishu_feishu_requests_total",
    "server_reminder_feishu_feishu_request_duration_seconds_bucket",
    "server_reminder_feishu_circuit_open_routes",
  ]) {
    assert.match(expressions, new RegExp(metric));
  }
  assert.doesNotMatch(expressions, /(?:source|route)\s*=~?/);

  const rules = await readFile("observability/prometheus-rules.yml", "utf8");
  for (const alert of [
    "ServerReminderFeishuDown",
    "ServerReminderFeishuCircuitOpen",
    "ServerReminderFeishuDeliveryFailureRatioHigh",
    "ServerReminderFeishuRequestLatencyHigh",
    "ServerReminderFeishuRateLimiting",
  ]) {
    assert.match(rules, new RegExp(`alert: ${alert}`));
  }
  assert.doesNotMatch(rules, /(?:source|route)\s*=~?/);
});

test("部署验收工具检查健康、受保护指标并仅在显式开启时测试投递", async (t) => {
  const target = await startVerificationTarget(t);
  const { stdout, stderr } = await execFileAsync(process.execPath, ["scripts/verify-deployment.mjs"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      REMINDER_BASE_URL: target.baseUrl,
      METRICS_API_TOKEN: METRICS_TOKEN,
      TEST_API_TOKEN: TEST_TOKEN,
      RUN_TEST_DELIVERY: "true",
    },
  });
  assert.equal(stderr, "");
  assert.match(stdout, /deployment verification: passed/);
  assert.match(stdout, /fixed test delivery/);
  assert.deepEqual(target.testRequests, [{
    authorization: `Bearer ${TEST_TOKEN}`,
    body: "{}",
  }]);
  assert.doesNotMatch(stdout, new RegExp(`${METRICS_TOKEN}|${TEST_TOKEN}`));
});

test("部署验收失败时不输出管理令牌", async (t) => {
  const target = await startVerificationTarget(t, 401);
  await assert.rejects(
    execFileAsync(process.execPath, ["scripts/verify-deployment.mjs"], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        REMINDER_BASE_URL: target.baseUrl,
        METRICS_API_TOKEN: METRICS_TOKEN,
      },
    }),
    (error) => {
      const output = JSON.stringify(error);
      return !output.includes(METRICS_TOKEN) && output.includes("metrics 返回 HTTP 401");
    },
  );
});
