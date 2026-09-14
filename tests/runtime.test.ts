import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "server-ssl-runtime-"));

const GIB = 1024 ** 3;

test("磁盘状态按剩余容量和比例分级", async () => {
  const { classifyStorageHealth } = await import("@/lib/runtime");
  assert.equal(classifyStorageHealth(100 * GIB, 40 * GIB), "healthy");
  assert.equal(classifyStorageHealth(100 * GIB, 10 * GIB), "warning");
  assert.equal(classifyStorageHealth(100 * GIB, 4 * GIB), "critical");
  assert.equal(classifyStorageHealth(10 * GIB, 0.5 * GIB), "critical");
});
