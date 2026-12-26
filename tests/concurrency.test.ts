import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { mapWithConcurrency } from "@/lib/concurrency";

test("并发执行不超过上限，结果按输入顺序返回", async () => {
  let running = 0;
  let peak = 0;
  const results = await mapWithConcurrency([1, 2, 3, 4], 2, async (value) => {
    running++;
    peak = Math.max(peak, running);
    if (value === 1) await setImmediate();
    running--;
    return value * 2;
  });
  assert.equal(peak, 2);
  assert.deepEqual(results, [2, 4, 6, 8]);
});

test("单项失败仍处理剩余目标，等待最慢目标结束才报告本轮失败", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const visited: number[] = [];
  let settled = false;
  const targets = [11, 12, 13, 14, 15, 16].map((id) => ({ id, host: "private.example" }));
  const cycle = mapWithConcurrency(targets, 2, async (target) => {
    visited.push(target.id);
    if (target.id === 12) await gate;
    else if (target.id !== 16) throw new Error(`写入失败 ${target.host} token=secret`);
  }).finally(() => { settled = true; });

  const rejection = assert.rejects(cycle, (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors.length, 4);
    assert.match(error.message, /4 个处理失败/);
    assert.match(error.message, /#11/);
    assert.doesNotMatch(error.message, /#15/);
    assert.doesNotMatch(error.message + JSON.stringify(error.errors), /private|secret|token/);
    return true;
  });
  // 第二个目标仍在等待。另一个执行槽必须在接连失败后继续工作。
  await setImmediate();
  const endedEarly = settled;
  const beforeRelease = [...visited];
  release();
  await rejection;
  assert.equal(endedEarly, false);
  assert.deepEqual(beforeRelease, [11, 12, 13, 14, 15, 16]);
  assert.deepEqual(visited, beforeRelease);
});

test("串行模式也会继续处理，非数字编号和原始异常不进入错误摘要", async () => {
  const visited: string[] = [];
  const cycle = mapWithConcurrency([{ id: "sensitive" }, { id: "next" }], 1, async ({ id }) => {
    visited.push(id);
    if (id === "sensitive") throw new Error("secret");
  });
  await assert.rejects(cycle, (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors, ["第 1 项"]);
    assert.doesNotMatch(error.message, /sensitive|secret/);
    return true;
  });
  assert.deepEqual(visited, ["sensitive", "next"]);
});
