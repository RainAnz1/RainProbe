import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assessSslStatus,
  hostnameFromHostHeader,
  parseSubjectAltNames,
} from "@/lib/probes/ssl";

const NOW = 2_000_000;
const validBase = {
  retrieved: true,
  notBefore: NOW - 100,
  notAfter: NOW + 100,
  hostnameValid: true,
  chainTrusted: true,
  selfSigned: false,
  now: NOW,
} as const;

test("SSL 状态：正常证书", () => {
  assert.equal(assessSslStatus(validBase), "valid");
});

test("SSL 状态：过期与尚未生效", () => {
  assert.equal(assessSslStatus({ ...validBase, notAfter: NOW - 1 }), "expired");
  assert.equal(assessSslStatus({ ...validBase, notBefore: NOW + 1 }), "not_yet_valid");
});

test("SSL 状态：域名不匹配、自签名和链不可信", () => {
  assert.equal(assessSslStatus({ ...validBase, hostnameValid: false }), "hostname_mismatch");
  assert.equal(assessSslStatus({ ...validBase, selfSigned: true }), "self_signed");
  assert.equal(assessSslStatus({ ...validBase, chainTrusted: false }), "untrusted_chain");
});

test("SSL 状态：未取得证书与信息不完整", () => {
  assert.equal(assessSslStatus({ ...validBase, retrieved: false }), "connection_error");
  assert.equal(assessSslStatus({ ...validBase, notAfter: null }), "unknown");
});

test("SSL SAN 解析", () => {
  assert.deepEqual(parseSubjectAltNames("DNS:example.com, DNS:www.example.com, IP Address:1.2.3.4"), [
    "example.com",
    "www.example.com",
    "1.2.3.4",
  ]);
  assert.deepEqual(parseSubjectAltNames(undefined), []);
});

test("自定义 Host 可提取为证书校验主机名", () => {
  assert.equal(hostnameFromHostHeader("app.example.com:8443", "1.2.3.4"), "app.example.com");
  assert.equal(hostnameFromHostHeader("[2001:db8::1]:443", "fallback"), "2001:db8::1");
  assert.equal(hostnameFromHostHeader("", "example.com"), "example.com");
});
