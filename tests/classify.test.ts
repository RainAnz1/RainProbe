import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyGfw, parseIcmpLatencyMs } from "@/lib/probes/classify";
import { classifyProbeError, httpStatusFromError, probeFailure, probeFailureLabel } from "@/lib/probes/probe-error";

test("classifyGfw: 任一探测成功即 ok", () => {
  assert.equal(
    classifyGfw([
      { name: "tcp:80", ok: false, latencyMs: null, error: "timeout" },
      { name: "tcp:443", ok: true, latencyMs: 25, error: null },
    ]),
    "ok",
  );
});

test("classifyGfw: 连接拒绝判 server_down（主机是活的）", () => {
  assert.equal(
    classifyGfw([
      { name: "tcp:80", ok: false, latencyMs: null, error: "connect ECONNREFUSED 1.2.3.4:80" },
      { name: "tcp:443", ok: false, latencyMs: null, error: "timeout" },
    ]),
    "server_down",
  );
});

test("classifyGfw: 全部超时判疑似被墙", () => {
  assert.equal(
    classifyGfw([
      { name: "tcp:80", ok: false, latencyMs: null, error: "timeout" },
      { name: "tcp:443", ok: false, latencyMs: null, error: "connect ETIMEDOUT" },
      { name: "http", ok: false, latencyMs: null, error: "fetch failed (connect ETIMEDOUT 1.2.3.4:80)" },
      { name: "https", ok: false, latencyMs: null, error: "fetch failed" },
    ]),
    "suspected_blocked",
  );
});

test("classifyGfw: 混合未知错误回退 unknown", () => {
  assert.equal(
    classifyGfw([
      { name: "tcp:80", ok: false, latencyMs: null, error: "some weird error" },
      { name: "tcp:443", ok: false, latencyMs: null, error: "timeout" },
    ]),
    "unknown",
  );
});

test("classifyGfw: 空列表 unknown", () => {
  assert.equal(classifyGfw([]), "unknown");
});

test("parseIcmpLatencyMs: linux iputils 格式", () => {  assert.equal(
    parseIcmpLatencyMs("64 bytes from 1.2.3.4: icmp_seq=1 ttl=52 time=23.4 ms"),
    23,
  );
});

test("parseIcmpLatencyMs: 无匹配返回 null", () => {
  assert.equal(parseIcmpLatencyMs("Request timeout for icmp_seq 0"), null);
});

test("classifyProbeError: 常见探测错误分类", () => {
  assert.equal(classifyProbeError("getaddrinfo ENOTFOUND missing.example"), "dns");
  assert.equal(classifyProbeError("connect ETIMEDOUT 1.2.3.4:443"), "timeout");
  assert.equal(classifyProbeError("connect ECONNREFUSED 1.2.3.4:80"), "connection_refused");
  assert.equal(classifyProbeError("self-signed certificate"), "tls");
  assert.equal(classifyProbeError("HTTP 503（期望 200-299）"), "http_status");
  assert.equal(classifyProbeError("connect ENETUNREACH"), "network");
  assert.equal(classifyProbeError("unexpected failure"), "unknown");
});

test("HTTP 异常只读实际响应码，区分状态码、探测错误与渠道返回值", () => {
  assert.equal(httpStatusFromError("HTTP 429（期望 200-399）（已重试 2 次）"), 429);
  assert.equal(httpStatusFromError("HTTP 503"), 503);
  assert.equal(httpStatusFromError("HTTP 302 Found"), 302);
  for (const error of [null, undefined, "HTTP 重定向次数超过 5 次", "timeout", "Webhook HTTP 502",
    "HTTP 0（期望 400-499）", "HTTP 5000", "HTTP 503x", "HTTP 600"]) {
    assert.equal(httpStatusFromError(error), null);
  }
  const sample = { ok: false, errorKind: null, error: "HTTP 502（期望 200-299）" };
  assert.deepEqual(probeFailure(sample), { errorKind: "http_status", httpStatus: 502 });
  assert.deepEqual(probeFailure({ ...sample, ok: true }), { errorKind: null, httpStatus: null });
  assert.equal(probeFailure({ ...sample, errorKind: "timeout" }).httpStatus, null);
  assert.equal(probeFailureLabel("http_status", 502), "HTTP 502 · 5xx");
  assert.equal(probeFailureLabel("http_status", 429), "HTTP 429 · 4xx");
  assert.equal(probeFailureLabel("http_status", null), "HTTP 状态异常");
});
