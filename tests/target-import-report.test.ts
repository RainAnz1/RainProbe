import assert from "node:assert/strict";
import { test } from "node:test";
import { failedTargetsJson, readTargetFile, targetImportReport } from "@/lib/target-import-report";

test("导入文件支持裸数组、带 targets 的旧格式和第 1 版导出文件", () => {
  const targets = [{ name: "甲" }, null];
  for (const source of [targets, { targets }, { version: 1, exportedAt: 100, targets }]) {
    assert.deepEqual(readTargetFile("\uFEFF" + JSON.stringify(source)), { targets });
  }
  for (const text of ["{", "null", "[]", "{}", '{"version":2,"targets":[{}]}', JSON.stringify(Array(501).fill({}))]) {
    assert.ok("error" in readTargetFile(text));
  }
});

test("按原始序号对应失败项，同名成功项不混入下载，完整保留待修正的配置", () => {
  const targets = [
    { name: "同名", host: "ok.example.invalid" },
    { name: " 同名 ", port: 0, tags: ["待修正"], extra: { nested: true } },
    null,
    { host: "unnamed.example.invalid" },
  ];
  const report = targetImportReport(targets, {
    created: 1, failed: 3, ok: false,
    results: [
      { index: 3, error: "名称必填" }, { index: 1, error: "端口无效" },
      { index: 0, id: 15 }, { index: 2, error: "目标必须是 JSON 对象" },
    ],
  });
  assert.ok(report);
  assert.equal(report.created, 1);
  assert.deepEqual(report.failures.map((item) => [item.index, item.name, item.error]), [
    [1, "同名", "端口无效"], [2, "未命名", "目标必须是 JSON 对象"], [3, "未命名", "名称必填"],
  ]);
  const text = failedTargetsJson(report);
  assert.deepEqual(JSON.parse(text), { version: 1, targets: targets.slice(1) });
  assert.deepEqual(readTargetFile(text), { targets: targets.slice(1) });
});

test("导入结果缺失、重复、越界、成功和错误矛盾时不生成重试清单", () => {
  const targets = [{ name: "甲" }, { name: "乙" }];
  const first = { index: 0, id: 1 };
  const second = { index: 1, error: "标签无效" };
  const mixed = { created: 1, failed: 1, results: [first, second] };
  for (const reply of [
    null, {}, { ...mixed, failed: 0 }, { ...mixed, created: 0 }, { ...mixed, results: [first] },
    { ...mixed, ok: true }, { created: 2, failed: 0, results: [first, { index: 1, id: 1 }] },
    ...[0, -1, 2, 1.5, "1"].map((index) => ({ ...mixed, results: [first, { ...second, index }] })),
    { ...mixed, results: [first, { ...second, id: 2 }] },
    { ...mixed, results: [first, { ...second, error: " " }] },
    { ...mixed, results: [{ ...first, id: 0 }, second] },
  ]) {
    assert.equal(targetImportReport(targets, reply), null);
  }
  assert.deepEqual(targetImportReport(targets, {
    created: 2, failed: 0, results: [first, { index: 1, id: 2 }],
  }), { created: 2, failures: [] });
});
