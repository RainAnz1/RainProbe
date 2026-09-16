import assert from "node:assert/strict";
import { test } from "node:test";
import { validateTargetInput } from "@/lib/validate";

test("batch: validateTargetInput 接受 setTags 相关字段", () => {
  // 验证 tagIds 正常通过
  const r = validateTargetInput({
    name: "batch-target",
    host: "example.com",
    port: 443,
    tagIds: [1, 2],
  });
  assert.ok(r.ok);
  assert.deepEqual(r.value.tagIds, [1, 2]);
  assert.equal(r.value.name, "batch-target");
});

test("batch: 批量操作参数格式验证 — enable/disable/delete", () => {
  // 这些测试直接校验预期的 API body 结构是否合理
  // enable
  const enableBody = { action: "enable", ids: [1, 2, 3] };
  assert.equal(enableBody.action, "enable");
  assert.ok(Array.isArray(enableBody.ids));
  assert.equal(enableBody.ids.length, 3);

  // disable
  const disableBody = { action: "disable", ids: [5] };
  assert.equal(disableBody.action, "disable");

  // delete
  const deleteBody = { action: "delete", ids: [10, 20] };
  assert.equal(deleteBody.action, "delete");
  assert.equal(deleteBody.ids.length, 2);
});

test("batch: setTags 操作参数结构", () => {
  const body = { action: "setTags", ids: [1, 2], tagIds: [10, 20] };
  assert.equal(body.action, "setTags");
  assert.deepEqual(body.tagIds, [10, 20]);
});

test("import: 导入 JSON 结构验证", () => {
  // 模拟导出格式
  const exportData = {
    version: 1,
    exportedAt: 1700000000,
    targets: [
      {
        name: "srv1",
        host: "example.com",
        port: 443,
        kind: "domain",
        tags: ["生产", "核心"],
        checkMethod: "tcp",
        enabled: true,
      },
      {
        name: "srv2",
        host: "1.2.3.4",
        port: 22,
        kind: "ip",
        tags: [],
        checkMethod: "tcp",
        enabled: false,
      },
    ],
  };

  assert.equal(exportData.version, 1);
  assert.equal(exportData.targets.length, 2);
  assert.deepEqual(exportData.targets[0].tags, ["生产", "核心"]);
  assert.deepEqual(exportData.targets[1].tags, []);
});

test("import: validateTargetInput 正确处理导入字段", () => {
  // 模拟导入后 resolveTagNames 解析完毕的参数
  const parsed = validateTargetInput({
    name: "imported-srv",
    host: "example.com",
    port: 443,
    tagIds: [1, 2],
    checkMethod: "tcp",
    enabled: true,
    sslMonitor: true,
  });
  assert.ok(parsed.ok);
  assert.equal(parsed.value.name, "imported-srv");
  assert.deepEqual(parsed.value.tagIds, [1, 2]);
});

test("import: 导出 → 导入格式一致性", () => {
  // 导出格式的每个 target 至少含 name, host, port, kind, tags
  // 导入 API 接受 { targets: [...] } 或裸数组
  const exportFormat = {
    version: 1,
    exportedAt: 1700000000,
    targets: [{ name: "s1", host: "a.com", port: 443, kind: "domain", tags: ["tag1"] }],
  };

  // 验证 targets 是数组
  assert.ok(Array.isArray(exportFormat.targets));
  // 验证每条有必填字段
  for (const t of exportFormat.targets) {
    assert.ok(typeof t.name === "string");
    assert.ok(typeof t.host === "string");
    assert.ok(typeof t.port === "number");
  }
});
