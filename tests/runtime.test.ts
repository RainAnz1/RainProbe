import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

process.env.DATABASE_TYPE = "sqlite";
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "server-ssl-runtime-"));

test("运行快照保留应用版本和调度状态", async () => {
  const { getRuntimeSnapshot } = await import("@/lib/runtime");
  const runtime = await getRuntimeSnapshot();
  assert.ok(runtime.application.schemaVersion > 0);
  assert.equal(runtime.worker.status, "starting");
  assert.deepEqual(runtime.jobs.map(({ name }) => name), ["probe", "ssl", "ssl-initial", "gfw", "maintenance"]);
  assert.ok(!("storage" in runtime));
});
