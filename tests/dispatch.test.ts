import assert from "node:assert/strict";
import { test } from "node:test";
import { httpSchemeForPort } from "@/lib/probes/dispatch";

test("HTTP 探测在常见 TLS 端口使用 HTTPS", () => {
  assert.equal(httpSchemeForPort(443), "https");
  assert.equal(httpSchemeForPort(8443), "https");
  assert.equal(httpSchemeForPort(9443), "https");
  assert.equal(httpSchemeForPort(80), "http");
  assert.equal(httpSchemeForPort(8080), "http");
});
