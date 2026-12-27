import assert from "node:assert/strict";
import { test } from "node:test";
import { SSL_STATUSES, SSL_STATUS_LABELS } from "@/lib/probes/ssl";
import { certificateAttentionLabel, needsCertificateAttention } from "@/lib/ssl-status";
import { targetFilter } from "@/lib/target-filter";

const target = {
  name: "杭州服务", host: "api.example.test", port: 8080, checkMethod: "http" as const,
  enabled: true, sslMonitor: true, httpHostHeader: "Shop.example.test",
};
const row = {
  target, monitoringStatus: "up" as const, tags: [{ id: 3, name: "生产" }],
  sslStatus: "valid" as const, sslDaysLeft: 30, lastHttpStatus: null,
};

test("HTTP 类别只筛当前不可用目标，保留原不可用筛选和标签范围", () => {
  const failed = { ...row, monitoringStatus: "down" as const, lastHttpStatus: 429 };
  const clientError = targetFilter("", "4xx", new Set([3]));
  const serverError = targetFilter("", "5xx", new Set());
  assert.equal(clientError(failed), true);
  assert.equal(serverError(failed), false);
  assert.equal(serverError({ ...failed, lastHttpStatus: 502 }), true);
  assert.equal(serverError({ ...failed, lastHttpStatus: null }), false);
  assert.equal(targetFilter("", "down", new Set())(failed), true);
  assert.equal(targetFilter("", "4xx", new Set([2]))(failed), false);
  for (const monitoringStatus of ["up", "disabled", "stale", "recovering", "degraded"] as const) {
    assert.equal(clientError({ ...failed, monitoringStatus }), false);
  }
});

test("证书需关注包括临期和检查异常，不影响连接状态筛选", () => {
  const matches = targetFilter("", "certificate", new Set());
  assert.equal(matches(row), true);
  assert.equal(certificateAttentionLabel(row), "证书剩余 30 天");
  assert.equal(matches({ ...row, sslDaysLeft: 31 }), false);
  assert.equal(matches({ ...row, sslStatus: null, sslDaysLeft: null }), false);
  assert.equal(matches({ ...row, target: { ...target, enabled: false } }), false);
  assert.equal(matches({ ...row, target: { ...target, sslMonitor: false } }), false);
  for (const status of SSL_STATUSES) {
    assert.equal(needsCertificateAttention(status, null), status !== "valid");
  }
  const failed = { ...row, sslStatus: "connection_error" as const, sslDaysLeft: null };
  assert.equal(matches(failed), true);
  assert.equal(certificateAttentionLabel(failed), SSL_STATUS_LABELS.connection_error);
  assert.equal(targetFilter("", "up", new Set())(failed), true);
  assert.equal(targetFilter("", "down", new Set())(failed), false);
});

test("从告警粘贴地址时区分端口，兼容 IPv6、虚拟主机和仅用 ICMP 的目标", () => {
  const match = (search: string) => targetFilter(search, "all", new Set());
  assert.equal(match(" API.EXAMPLE.TEST:8080 ")(row), true);
  assert.equal(match("api.example.test:80")(row), false);
  const secondPort = { ...row, target: { ...target, port: 80 } };
  assert.deepEqual([row, secondPort].filter(match("api.example.test:80")), [secondPort]);
  assert.equal(match("SHOP.example.test")(row), true);
  assert.equal(match("shop.example.test:8080")(row), true);
  assert.equal(match("shop.example.test:443")({ ...row, target: { ...target, httpHostHeader: "shop.example.test:443" } }), true);
  const ipv6 = { ...row, target: { ...target, host: "2001:db8::1", checkMethod: "icmp" as const } };
  assert.equal(match("2001:db8::1")(ipv6), true);
  assert.equal(match("[2001:DB8::1]:8080")(ipv6), true);
  assert.equal(match("[2001:db8::1]:80")(ipv6), false);
  const ping = { ...ipv6, target: { ...ipv6.target, sslMonitor: false } };
  assert.equal(match("[2001:db8::1]:8080")(ping), false);
  assert.equal(match("Shop")(ping), false);
  assert.equal(match("2001:db8::1（ICMP）")(ping), true);
});

test("证书筛选可与原名称、标签搜索和多标签筛选叠加", () => {
  assert.equal(targetFilter("杭州", "certificate", new Set([1, 3]))(row), true);
  assert.equal(targetFilter("生产", "certificate", new Set([1]))(row), false);
  assert.equal(targetFilter("生产", "certificate", new Set([3]))(row), true);
  assert.equal(targetFilter("其他", "certificate", new Set([3]))(row), false);
  const addressInText = targetFilter("api.example.test:443", "all", new Set());
  assert.equal(addressInText({ ...row, target: { ...target, name: "主站 api.example.test:443（北京）" } }), true);
  assert.equal(addressInText({ ...row, tags: [{ id: 4, name: "备用 api.example.test:443" }] }), true);
});
