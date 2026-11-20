import assert from "node:assert/strict";
import test from "node:test";
import { CircuitOpenError, FeishuCircuitBreaker } from "../src/circuit-breaker.js";

const failure = () => Promise.reject(new Error("delivery failed"));

test("按路由累计失败并在阈值后熔断", async () => {
  const breaker = new FeishuCircuitBreaker(2, 60);
  await assert.rejects(breaker.execute("default", 100, failure), /delivery failed/);
  await assert.rejects(breaker.execute("default", 101, failure), /delivery failed/);
  assert.equal(breaker.openRoutes(101), 1);

  let called = false;
  await assert.rejects(
    breaker.execute("default", 102, async () => {
      called = true;
    }),
    (error) => error instanceof CircuitOpenError && error.retryAfterSeconds === 59,
  );
  assert.equal(called, false);
});

test("不同路由互不影响且成功会清除失败计数", async () => {
  const breaker = new FeishuCircuitBreaker(2, 60);
  await assert.rejects(breaker.execute("ops", 100, failure));
  assert.equal(await breaker.execute("dev", 100, async () => "ok"), "ok");
  assert.equal(await breaker.execute("ops", 101, async () => "recovered"), "recovered");
  await assert.rejects(breaker.execute("ops", 102, failure));
  assert.equal(breaker.openRoutes(102), 0);
});

test("冷却结束只允许一个探测并根据结果关闭或重新熔断", async () => {
  const breaker = new FeishuCircuitBreaker(1, 30);
  await assert.rejects(breaker.execute("ops", 100, failure));

  let resolveProbe: (() => void) | undefined;
  const probe = breaker.execute("ops", 130, () => new Promise<void>((resolve) => {
    resolveProbe = resolve;
  }));
  await assert.rejects(
    breaker.execute("ops", 130, async () => undefined),
    (error) => error instanceof CircuitOpenError && error.retryAfterSeconds === 1,
  );
  resolveProbe?.();
  await probe;
  assert.equal(breaker.openRoutes(130), 0);

  await assert.rejects(breaker.execute("ops", 140, failure));
  await assert.rejects(breaker.execute("ops", 170, failure));
  await assert.rejects(
    breaker.execute("ops", 171, async () => undefined),
    (error) => error instanceof CircuitOpenError && error.retryAfterSeconds === 29,
  );
});

test("阈值为零时关闭熔断功能", async () => {
  const breaker = new FeishuCircuitBreaker(0, 60);
  await assert.rejects(breaker.execute("default", 100, failure));
  await assert.rejects(breaker.execute("default", 100, failure));
  assert.equal(breaker.openRoutes(100), 0);
});
