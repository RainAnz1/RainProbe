import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyGfw, classifyGfwCrossRegion, parseIcmpLatencyMs } from "@/lib/probes/classify";
import { classifyProbeError } from "@/lib/probes/probe-error";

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

test("classifyGfwCrossRegion: 国内全阻断 + 海外可达 → confirmed_blocked", () => {
  assert.equal(
    classifyGfwCrossRegion([
      { nodeId: "cn-1", region: "cn", verdict: "suspected_blocked" },
      { nodeId: "cn-2", region: "cn", verdict: "suspected_blocked" },
      { nodeId: "os-1", region: "overseas", verdict: "ok" },
    ]),
    "confirmed_blocked",
  );
});

test("classifyGfwCrossRegion: 国内与海外均不可达 → server_down", () => {
  assert.equal(
    classifyGfwCrossRegion([
      { nodeId: "cn-1", region: "cn", verdict: "suspected_blocked" },
      { nodeId: "os-1", region: "overseas", verdict: "server_down" },
    ]),
    "server_down",
  );
});

test("classifyGfwCrossRegion: 全部节点正常 → ok", () => {
  assert.equal(
    classifyGfwCrossRegion([
      { nodeId: "cn-1", region: "cn", verdict: "ok" },
      { nodeId: "os-1", region: "overseas", verdict: "ok" },
    ]),
    "ok",
  );
});

test("classifyGfwCrossRegion: 国内部分阻断 → suspected_blocked", () => {
  assert.equal(
    classifyGfwCrossRegion([
      { nodeId: "cn-1", region: "cn", verdict: "suspected_blocked" },
      { nodeId: "cn-2", region: "cn", verdict: "ok" },
      { nodeId: "os-1", region: "overseas", verdict: "ok" },
    ]),
    "suspected_blocked",
  );
});

test("classifyGfwCrossRegion: 仅单区域节点时回退为该区域共识", () => {
  assert.equal(
    classifyGfwCrossRegion([
      { nodeId: "os-1", region: "overseas", verdict: "suspected_blocked" },
      { nodeId: "os-2", region: "overseas", verdict: "suspected_blocked" },
    ]),
    "suspected_blocked",
  );
  assert.equal(
    classifyGfwCrossRegion([{ nodeId: "__local__", region: "", verdict: "ok" }]),
    "ok",
  );
});

test("classifyGfwCrossRegion: 空列表 unknown", () => {
  assert.equal(classifyGfwCrossRegion([]), "unknown");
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
