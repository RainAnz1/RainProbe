import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyGfw, parseIcmpLatencyMs } from "@/lib/probes/classify";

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

test("parseIcmpLatencyMs: linux iputils 格式", () => {
  assert.equal(
    parseIcmpLatencyMs("64 bytes from 1.2.3.4: icmp_seq=1 ttl=52 time=23.4 ms"),
    23,
  );
});

test("parseIcmpLatencyMs: 无匹配返回 null", () => {
  assert.equal(parseIcmpLatencyMs("Request timeout for icmp_seq 0"), null);
});
