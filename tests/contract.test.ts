import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { SERVICE_VERSION } from "../src/version.js";

type JsonObject = Record<string, unknown>;

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8")) as JsonObject;
const contract = JSON.parse(readFileSync(join(projectRoot, "docs", "openapi.json"), "utf8")) as JsonObject;

function object(value: unknown, label: string): JsonObject {
  assert.ok(value && typeof value === "object" && !Array.isArray(value), `${label} must be an object`);
  return value as JsonObject;
}

test("运行时、包和 OpenAPI 使用同一个正式版本", () => {
  const info = object(contract.info, "info");
  assert.equal(SERVICE_VERSION, "1.2.0");
  assert.equal(packageJson.version, SERVICE_VERSION);
  assert.equal(info.version, SERVICE_VERSION);
  assert.equal(contract.openapi, "3.1.0");
});

test("OpenAPI 冻结全部 V1 路径和 HTTP 方法", () => {
  const paths = object(contract.paths, "paths");
  const expected = new Map([
    ["/health/live", "get"],
    ["/health/ready", "get"],
    ["/metrics", "get"],
    ["/api/v1/admin/deliveries", "get"],
    ["/api/v1/admin/test-delivery", "post"],
    ["/api/v1/alerts/server-ssl", "post"],
    ["/api/v1/alerts", "post"],
    ["/api/v1/alerts/{source}", "post"],
    ["/api/v1/adapters/alertmanager/{source}", "post"],
    ["/api/v1/adapters/grafana/{source}", "post"],
    ["/api/v1/adapters/sentry/{source}", "post"],
  ]);
  assert.deepEqual(Object.keys(paths).sort(), [...expected.keys()].sort());
  for (const [path, method] of expected) {
    const pathItem = object(paths[path], path);
    assert.ok(pathItem[method], `${method.toUpperCase()} ${path} missing`);
  }
});

test("V1 核心载荷字段和认证要求保持稳定", () => {
  const components = object(contract.components, "components");
  const schemas = object(components.schemas, "schemas");
  const serverSsl = object(schemas.ServerSslAlert, "ServerSslAlert");
  const generic = object(schemas.GenericAlert, "GenericAlert");
  assert.deepEqual(serverSsl.required, ["title", "body", "ts"]);
  assert.deepEqual(generic.required, ["id", "source", "severity", "title", "body", "ts"]);

  const paths = object(contract.paths, "paths");
  for (const path of [
    "/api/v1/admin/test-delivery",
    "/api/v1/alerts/server-ssl",
    "/api/v1/alerts",
    "/api/v1/alerts/{source}",
    "/api/v1/adapters/alertmanager/{source}",
    "/api/v1/adapters/grafana/{source}",
    "/api/v1/adapters/sentry/{source}",
  ]) {
    const operation = object(object(paths[path], path).post, `${path}.post`);
    assert.ok(Array.isArray(operation.security) && operation.security.length > 0, `${path} security missing`);
    const responses = object(operation.responses, `${path}.responses`);
    for (const status of ["200", "400", "401", "413", "415", "429", "502", "503"]) {
      assert.ok(responses[status], `${path} response ${status} missing`);
    }
  }
});

test("公开健康响应包含版本但不包含配置凭据", () => {
  const serialized = JSON.stringify(contract);
  for (const forbidden of ["webhookUrl", "FEISHU_SECRET", "SERVER_SSL_WEBHOOK_SECRET"]) {
    assert.doesNotMatch(serialized, new RegExp(forbidden, "i"));
  }
  const schemas = object(object(contract.components, "components").schemas, "schemas");
  for (const name of ["Liveness", "Readiness"]) {
    const properties = object(object(schemas[name], name).properties, `${name}.properties`);
    assert.deepEqual(object(properties.version, `${name}.version`).const, SERVICE_VERSION);
  }
});
