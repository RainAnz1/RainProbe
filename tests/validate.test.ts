import assert from "node:assert/strict";
import { test } from "node:test";
import { isValidHost, normalizeHost, validateTargetInput } from "@/lib/validate";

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

test("validate: 主机、端口和证书域名不能被隐式转换成另一地址", () => {
  const base = { name: "a", host: "example.test", sslMonitor: true };
  for (const host of ["127.1", "010.0.0.1", "0x7f000001", "256.0.0.1"]) {
    assert.equal(validateTargetInput({ ...base, host }).ok, false);
  }
  for (const port of [true, [443], "0x50", null, "1e3"]) {
    assert.equal(validateTargetInput({ ...base, port }).ok, false);
  }
  for (const httpHostHeader of ["https://example.test", "app/a", "user@app", "010.0.0.1:443", "app:", "app:65536"]) {
    assert.equal(validateTargetInput({ ...base, httpHostHeader }).ok, false);
    assert.equal(validateTargetInput({ ...base, checkMethod: "http", sslMonitor: false, httpHostHeader }).ok, false);
  }
  for (const httpHostHeader of ["app.test", "app.test:8443", "[2001:db8::1]:443", "127.0.0.1"]) {
    assert.ok(validateTargetInput({ ...base, httpHostHeader, port: "8443" }).ok);
  }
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
  assert.equal(r.value.httpScheme, "auto");
  assert.equal(r.value.httpPath, "/");
  assert.equal(r.value.httpMethod, "GET");
  assert.equal(r.value.httpHostHeader, "");
  assert.equal(r.value.expectedStatusMin, 200);
  assert.equal(r.value.expectedStatusMax, 399);
  assert.equal(r.value.timeoutMs, 3000);
  assert.equal(r.value.retries, 0);
  assert.equal(r.value.recoveryThreshold, 1);
  assert.equal(r.value.alertsEnabled, true);
  assert.equal(r.value.alertDownEnabled, true);
  assert.equal(r.value.alertSslEnabled, true);
  assert.equal(r.value.alertGfwEnabled, true);
  assert.equal(r.value.quietStartMin, null);
  assert.equal(r.value.quietEndMin, null);
  assert.equal(r.value.maintenanceUntil, null);
  assert.equal(r.value.alertEscalationEnabled, true);
  assert.equal(r.value.alertEscalationSteps, null);
  assert.equal(r.value.enabled, true);
  assert.equal(r.value.sslMonitor, true);
});

test("validate: HTTP 精细配置", () => {
  const r = validateTargetInput({
    name: "health",
    host: "example.com",
    port: 10443,
    checkMethod: "http",
    httpScheme: "https",
    httpPath: "/health?full=1",
    httpMethod: "head",
    httpHostHeader: "app.example.com",
    expectedStatusMin: 200,
    expectedStatusMax: 299,
    timeoutMs: 5000,
    retries: 2,
    recoveryThreshold: 3,
  });
  assert.ok(r.ok);
  assert.equal(r.value.httpMethod, "HEAD");
  assert.equal(r.value.httpPath, "/health?full=1");
  assert.equal(r.value.recoveryThreshold, 3);
});

test("validate: 拒绝非法 HTTP 配置", () => {
  const base = { name: "a", host: "example.com", checkMethod: "http" };
  assert.ok(!validateTargetInput({ ...base, httpScheme: "ftp" }).ok);
  assert.ok(!validateTargetInput({ ...base, httpPath: "health" }).ok);
  assert.ok(!validateTargetInput({ ...base, httpMethod: "POST" }).ok);
  assert.ok(!validateTargetInput({ ...base, httpHostHeader: "good\r\nX-Bad: 1" }).ok);
  assert.ok(!validateTargetInput({ ...base, expectedStatusMin: 400, expectedStatusMax: 299 }).ok);
  assert.ok(!validateTargetInput({ ...base, timeoutMs: 499 }).ok);
  assert.ok(!validateTargetInput({ ...base, retries: 4 }).ok);
  assert.ok(!validateTargetInput({ ...base, recoveryThreshold: 0 }).ok);
  assert.ok(!validateTargetInput({ ...base, recoveryThreshold: 11 }).ok);
  assert.ok(!validateTargetInput({ ...base, tagId: 0 }).ok);
  assert.ok(!validateTargetInput({ ...base, tagId: "not-a-number" }).ok);
  assert.ok(!validateTargetInput({ ...base, quietStartMin: 120 }).ok);
  assert.ok(!validateTargetInput({ ...base, quietStartMin: -1, quietEndMin: 60 }).ok);
  assert.ok(!validateTargetInput({ ...base, quietStartMin: 60, quietEndMin: 60 }).ok);
  assert.ok(!validateTargetInput({ ...base, maintenanceUntil: 4_102_444_801 }).ok);
  assert.ok(!validateTargetInput({ ...base, alertEscalationSteps: "120,30" }).ok);
  assert.ok(!validateTargetInput({ ...base, alertEscalationSteps: "30,30" }).ok);
  assert.ok(!validateTargetInput({ ...base, alertEscalationSteps: "0" }).ok);
  assert.ok(!validateTargetInput({ ...base, alertEscalationSteps: "10081" }).ok);
  assert.ok(!validateTargetInput({ ...base, alertEscalationSteps: "1,2,3,4,5,6" }).ok);
  assert.ok(!validateTargetInput({ ...base, alertEscalationSteps: { bad: true } }).ok);
});

test("validate: 每目标告警规则与跨午夜静默时段", () => {
  const r = validateTargetInput({
    name: "quiet",
    host: "example.com",
    alertsEnabled: true,
    alertDownEnabled: false,
    alertSslEnabled: true,
    alertGfwEnabled: false,
    quietStartMin: 22 * 60,
    quietEndMin: 7 * 60,
    maintenanceUntil: 2_000_000_000,
  });
  assert.ok(r.ok);
  assert.equal(r.value.alertDownEnabled, false);
  assert.equal(r.value.quietStartMin, 1320);
  assert.equal(r.value.quietEndMin, 420);
  assert.equal(r.value.maintenanceUntil, 2_000_000_000);
});

test("validate: 升级策略阶梯规范化", () => {
  const base = { name: "t", host: "example.com" };

  const overridden = validateTargetInput({ ...base, alertEscalationSteps: " 15 , 60，180 " });
  assert.ok(overridden.ok);
  assert.equal(overridden.value.alertEscalationSteps, "15,60,180");
  assert.equal(overridden.value.alertEscalationEnabled, true);

  // 留空表示沿用全局默认阶梯，统一存为 null
  for (const raw of ["", "   ", null]) {
    const blank = validateTargetInput({ ...base, alertEscalationSteps: raw });
    assert.ok(blank.ok);
    assert.equal(blank.value.alertEscalationSteps, null);
  }

  const disabled = validateTargetInput({ ...base, alertEscalationEnabled: false });
  assert.ok(disabled.ok);
  assert.equal(disabled.value.alertEscalationEnabled, false);
});

test("validate: 非对象请求体", () => {
  assert.ok(!validateTargetInput(null).ok);
  assert.ok(!validateTargetInput("str").ok);
});

test("isValidHost: IPv6 支持", () => {
  assert.ok(isValidHost("::1"));
  assert.ok(isValidHost("2606:4700::1111"));
  assert.ok(isValidHost("[2606:4700::1111]"));
  assert.equal(normalizeHost("[2606:4700::1111]"), "2606:4700::1111");
  const bracketed = validateTargetInput({ name: "v6", host: "[2606:4700::1111]" });
  assert.ok(bracketed.ok);
  assert.equal(bracketed.value.host, "2606:4700::1111");
  assert.equal(bracketed.value.kind, "ip");
});
