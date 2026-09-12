import assert from "node:assert/strict";
import { test } from "node:test";
import { isValidHost, validateTargetInput } from "@/lib/validate";

test("validate: 合法域名与 IP", () => {
  const a = validateTargetInput({ name: "a", host: "example.com" });
  assert.ok(a.ok);
  const b = validateTargetInput({ name: "a", host: "1.2.3.4", port: 22 });
  assert.ok(b.ok);
});

test("validate: 非法 host 被拒绝", () => {
  assert.ok(!validateTargetInput({ name: "a", host: "not valid host!" }).ok);
  assert.ok(!validateTargetInput({ name: "a", host: "" }).ok);
  assert.ok(!validateTargetInput({ name: "a", host: "-bad.com" }).ok);
});

test("validate: 端口越界被拒绝", () => {
  assert.ok(!validateTargetInput({ name: "a", host: "example.com", port: 70000 }).ok);
  assert.ok(!validateTargetInput({ name: "a", host: "example.com", port: 0 }).ok);
});

test("validate: kind 由 host 自动识别", () => {
  const ip = validateTargetInput({ name: "a", host: "1.2.3.4" });
  assert.ok(ip.ok && ip.value.kind === "ip");
  const domain = validateTargetInput({ name: "a", host: "example.com" });
  assert.ok(domain.ok && domain.value.kind === "domain");
});

test("validate: 缺省值", () => {
  const r = validateTargetInput({ name: "a", host: "example.com" });
  assert.ok(r.ok);
  assert.equal(r.value.port, 443);
  assert.equal(r.value.checkMethod, "tcp");
  assert.equal(r.value.enabled, true);
  assert.equal(r.value.sslMonitor, true);
});

test("validate: 非对象请求体", () => {
  assert.ok(!validateTargetInput(null).ok);
  assert.ok(!validateTargetInput("str").ok);
});

test("isValidHost: IPv6 支持", () => {
  assert.ok(isValidHost("::1"));
  assert.ok(isValidHost("2606:4700::1111"));
});
