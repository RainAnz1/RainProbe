import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { Target } from "@/lib/db";
import { runProbeForTarget } from "@/lib/probes/dispatch";
import { httpCheck } from "@/lib/probes/http";
import { httpStatusFromError } from "@/lib/probes/probe-error";

async function withServer(
  handler: http.RequestListener,
  run: (port: number) => Promise<void>,
): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    await run(port);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

test("HTTP 探测发送配置的方法、路径和 Host 请求头", async () => {
  let observed: { method?: string; url?: string; host?: string } = {};
  await withServer((req, res) => {
    observed = { method: req.method, url: req.url, host: req.headers.host };
    res.writeHead(204).end();
  }, async (port) => {
    const result = await httpCheck(`http://127.0.0.1:${port}/ready?full=1`, 1000, {
      method: "HEAD",
      hostHeader: "app.example.com",
      expectedStatusMin: 200,
      expectedStatusMax: 299,
    });
    assert.equal(result.ok, true);
    assert.deepEqual(observed, {
      method: "HEAD",
      url: "/ready?full=1",
      host: "app.example.com",
    });
  });
});

test("HTTP 探测展示期望状态码范围", async () => {
  await withServer((_req, res) => res.writeHead(503).end(), async (port) => {
    const result = await httpCheck(`http://127.0.0.1:${port}/`, 1000, {
      expectedStatusMin: 200,
      expectedStatusMax: 299,
    });
    assert.equal(result.ok, false);
    assert.equal(result.error, "HTTP 503（期望 200-299）");
    assert.equal(httpStatusFromError(result.error), 503);
  });
});

test("HTTP 404 在期望范围内算成功，不产生失败状态码", async () => {
  await withServer((_req, res) => res.writeHead(404).end(), async (port) => {
    const result = await httpCheck(`http://127.0.0.1:${port}/`, 1000, {
      expectedStatusMin: 404, expectedStatusMax: 404,
    });
    assert.equal(result.ok, true);
    assert.equal(httpStatusFromError(result.error), null);
  });
});

test("目标探测按配置重试并可在后续尝试恢复", async () => {
  let requests = 0;
  await withServer((_req, res) => {
    requests += 1;
    res.writeHead(requests === 1 ? 503 : 200).end();
  }, async (port) => {
    const target: Target = {
      id: 1,
      name: "retry",
      host: "127.0.0.1",
      port,
      kind: "ip",
      groupName: "",
      tagId: null,
      checkMethod: "http",
      httpScheme: "http",
      httpPath: "/",
      httpMethod: "GET",
      httpHostHeader: "",
      expectedStatusMin: 200,
      expectedStatusMax: 299,
      timeoutMs: 1000,
      retries: 1,
      recoveryThreshold: 1,
      settingsRevision: 0,
      probeRevision: 0,
      sslRevision: 0,
      gfwRevision: 0,
      alertsEnabled: true,
      alertDownEnabled: true,
      alertSslEnabled: true,
      alertGfwEnabled: true,
      quietStartMin: null,
      quietEndMin: null,
      maintenanceUntil: null,
      alertEscalationEnabled: true,
      alertEscalationSteps: null,
      enabled: true,
      sslMonitor: false,
      createdAt: 1,
    };
    const result = await runProbeForTarget(target);
    assert.equal(result.ok, true);
    assert.equal(requests, 2);
    assert.equal(httpStatusFromError(result.error), null);
  });
});
