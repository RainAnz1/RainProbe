import assert from "node:assert/strict";
import { test } from "node:test";
import { buildHttpProbeUrl, httpSchemeForPort, retryProbe } from "@/lib/probes/dispatch";
import { parseTargetAddress, suggestSslMonitor } from "@/lib/target-address";
import { validateTargetInput } from "@/lib/validate";

test("新建目标的证书监控建议遵循 HTTP 实际协议，单独 Ping 不默认检查证书", () => {
  assert.equal(suggestSslMonitor("icmp", 443, "auto"), false);
  assert.equal(suggestSslMonitor("tcp", 443, "auto"), true);
  assert.equal(suggestSslMonitor("tcp", 22, "auto"), false);
  assert.equal(suggestSslMonitor("http", 9443, "auto"), true);
  assert.equal(suggestSslMonitor("http", 10443, "https"), true);
  assert.equal(suggestSslMonitor("http", 443, "http"), false);
});

test("网址辅助填写保留协议、非标准端口和查询参数，忽略浏览器片段", () => {
  for (const input of ["https://example.com/", "http://intranet:443/live", "https://[2001:db8::1]:9443/ready?q=1"]) {
    const address = parseTargetAddress(input + "#section");
    assert.ok(address && "scheme" in address && address.scheme);
    const parsed = validateTargetInput({
      name: "官网", host: address.host, port: address.port, checkMethod: "http",
      httpScheme: address.scheme, httpPath: address.path,
    });
    assert.ok(parsed.ok);
    const { host, port, httpScheme, httpPath } = parsed.value;
    assert.equal(buildHttpProbeUrl(host, port, httpScheme, httpPath), input);
  }
});

test("仅拆分明确的主机与端口，不把裸 IPv6 当成带端口的地址", () => {
  for (const input of ["example.test", "192.0.2.1", "::1", "2001:db8::443", "[2001:db8::1]"]) {
    assert.equal(parseTargetAddress(input), null);
  }
  assert.deepEqual(parseTargetAddress("host:8080"), { host: "host", port: 8080, scheme: null });
  assert.deepEqual(parseTargetAddress("[::1]:80"), { host: "[::1]", port: 80, scheme: null });
  for (const input of [
    "ftp://host", "https:///host", "http://user:secret@host/", "http://127.1", "host/path",
    "010.0.0.1:80", "127.1:8080", "0x7f000001", "http://192.168.001.1",
    "host:", "host:x", "host:0", "[::1]:65536", "https://example.test:0", "https://host/" + "a".repeat(512),
  ]) {
    const result = parseTargetAddress(input);
    assert.ok(result && "error" in result);
    assert.doesNotMatch(result.error, /secret/);
  }
});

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
