import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

test("总览跨批读取时按目标匹配最新检查、恢复进度及 24 小时历史", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "rainprobe-overview-"));
  process.env.DATA_DIR = dir;
  process.env.DATABASE_TYPE = "sqlite";
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { db, schema, sqlite } = await import("@/lib/db");
  assert.ok(sqlite && path.dirname(sqlite.name) === dir);
  const { getTargetsWithStatus, getOverviewSummary, summarize } = await import("@/lib/queries");
  const now = 1_700_000_000;
  const ids = Array.from({ length: 106 }, (_, i) => i + 1);
  const recovering = ids.slice(0, 101);
  try {
    assert.deepEqual(await getTargetsWithStatus(now, 5), []);
    await db.insert(schema.targets).values(ids.map((id) => ({
      id, name: String(id).padStart(3, "0"), host: `host${id}.example.test`, createdAt: now - 90_000,
      enabled: id !== 102, recoveryThreshold: 3, probeRevision: 2, sslRevision: 3, gfwRevision: 4,
    })));
    await db.insert(schema.incidents).values(recovering.map((targetId) => ({
      targetId, kind: "down", startedAt: now - 60, summary: "连接失败",
    })));
    await db.insert(schema.probeResults).values(recovering.flatMap((targetId) => [
      { targetId, method: "tcp", revision: 2, ts: now - 60, ok: false },
      { targetId, method: "tcp", revision: 2, ts: now - 1, ok: true, latencyMs: targetId },
    ]));
    const probe = { targetId: 101, method: "tcp", revision: 2, ts: now, ok: false };
    await db.insert(schema.probeResults).values([
      { ...probe, ts: now - 1, ok: true, latencyMs: 700 },
      { ...probe, revision: 1, retryCount: 3, latencyMs: 9000 },
      { ...probe, ts: now - 86_400, ok: true, retryCount: 2 },
      { ...probe, ts: now - 86_401 },
      { ...probe, nodeId: "remote" },
      { ...probe, ts: now + 1 },
      { ...probe, targetId: 102 },
      { ...probe, targetId: 104, error: "getaddrinfo ENOTFOUND" },
      { ...probe, targetId: 105, ts: now - 30, ok: true, retryCount: 3, latencyMs: 0 },
      { ...probe, targetId: 105, ok: true },
      { ...probe, targetId: 106, ok: true },
    ]);
    const ssl = { targetId: 101, revision: 3, ts: now - 1, valid: false };
    await db.insert(schema.sslChecks).values([
      { ...ssl, status: "expired", daysLeft: -2 },
      { ...ssl, status: "connection_error" },
      { ...ssl, revision: 2, ts: now, valid: true, status: "valid", daysLeft: 90 },
      { ...ssl, ts: now + 1, valid: true, status: "valid", daysLeft: 90 },
    ]);
    const gfw = { targetId: 101, revision: 4, ts: now - 1 };
    await db.insert(schema.gfwChecks).values([
      { ...gfw, verdict: "unknown" },
      { ...gfw, verdict: "ok" },
      { ...gfw, revision: 3, ts: now, verdict: "suspected_blocked" },
      { ...gfw, nodeId: "remote", ts: now, verdict: "server_down" },
      { ...gfw, ts: now + 1, verdict: "suspected_blocked" },
    ]);
    await db.insert(schema.tags).values([{ id: 1, name: "Z", createdAt: now }, { id: 2, name: "A", createdAt: now }]);
    await db.insert(schema.targetTags).values([{ targetId: 101, tagId: 1 }, { targetId: 101, tagId: 2 }]);

    const rows = await getTargetsWithStatus(now, 5);
    assert.deepEqual(await getOverviewSummary(now), summarize(rows));
    assert.deepEqual(rows.map((row) => row.target.id), ids);
    for (const row of rows.slice(0, 100)) {
      assert.equal(row.monitoringStatus, "recovering");
      assert.equal(row.recoveryCount, 1);
      assert.equal(row.lastLatencyMs, row.target.id);
      assert.equal(row.uptime24h, 50);
    }
    const [last, disabled, empty, failed, retried, untimed] = rows.slice(100);
    assert.equal(last.monitoringStatus, "recovering");
    assert.equal(last.recoveryCount, 2);
    assert.equal(last.lastProbeTs, now - 1);
    assert.equal(last.lastLatencyMs, 700);
    assert.equal(last.uptime24h, 60); // 5 次本机探测中 3 次成功，包含旧版本和窗口起点。
    assert.deepEqual(last.quality24h, {
      total: 5, failed: 2, retried: 1, firstTryPct: 40, avgLatencyMs: 401, // (101 + 700) / 2
    });
    assert.deepEqual([last.sslStatus, last.sslDaysLeft, last.gfwVerdict], ["connection_error", null, "ok"]);
    assert.deepEqual(last.tags.map((tag) => tag.name), ["A", "Z"]);
    assert.equal(disabled.monitoringStatus, "disabled");
    assert.equal(disabled.quality24h.failed, 1);
    assert.deepEqual([empty.monitoringStatus, empty.lastProbeTs, empty.uptime24h], ["pending", null, null]);
    assert.deepEqual(empty.quality24h, {
      total: 0, failed: 0, retried: 0, firstTryPct: null, avgLatencyMs: null,
    });
    assert.deepEqual([failed.monitoringStatus, failed.lastErrorKind, failed.uptime24h], ["down", "dns", 0]);
    assert.deepEqual(failed.quality24h, {
      total: 1, failed: 1, retried: 0, firstTryPct: 0, avgLatencyMs: null,
    });
    assert.deepEqual([retried.monitoringStatus, retried.uptime24h], ["up", 100]);
    assert.deepEqual(retried.quality24h, {
      total: 2, failed: 0, retried: 1, firstTryPct: 50, avgLatencyMs: 0,
    });
    assert.deepEqual(untimed.quality24h, {
      total: 1, failed: 0, retried: 0, firstTryPct: 100, avgLatencyMs: null,
    });
  } finally {
    sqlite.close();
  }
});
