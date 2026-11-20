import assert from "node:assert/strict";
import { test } from "node:test";
import { buildHttpProbeUrl, httpSchemeForPort, retryProbe } from "@/lib/probes/dispatch";

test("HTTP 探测在常见 TLS 端口使用 HTTPS", () => {
  assert.equal(httpSchemeForPort(443), "https");
  assert.equal(httpSchemeForPort(8443), "https");
  assert.equal(httpSchemeForPort(9443), "https");
  assert.equal(httpSchemeForPort(80), "http");
  assert.equal(httpSchemeForPort(8080), "http");
});

test("HTTP URL 支持显式协议、非标准端口、路径和 IPv6", () => {
  assert.equal(buildHttpProbeUrl("example.com", 443, "http", "/ready"), "http://example.com:443/ready");
  assert.equal(buildHttpProbeUrl("example.com", 10443, "https", "/health?q=1"), "https://example.com:10443/health?q=1");
  assert.equal(buildHttpProbeUrl("::1", 80, "http", "/"), "http://[::1]/");
  assert.equal(buildHttpProbeUrl("example.com", 9443, "auto", "/"), "https://example.com:9443/");
});

test("探测重试后成功仍保留失败次数", async () => {
  let attempts = 0;
  const result = await retryProbe(async () => {
    attempts += 1;
    return attempts === 1
      ? { ok: false, latencyMs: null, error: "timeout" }
      : { ok: true, latencyMs: 20 };
  }, 2);
  assert.deepEqual(result, { ok: true, latencyMs: 20, retryCount: 1 });
});
