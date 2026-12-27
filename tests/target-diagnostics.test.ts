import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

test("目标详情只对照当前配置上次读到的证书，保留本次失败和长期未恢复事件", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "rainprobe-diagnostics-"));
  process.env.DATA_DIR = dir;
  process.env.DATABASE_TYPE = "sqlite";
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { db, schema, sqlite } = await import("@/lib/db");
  assert.ok(sqlite && path.dirname(sqlite.name) === dir);
  const { getTargetDiagnostics } = await import("@/lib/target-diagnostics");
  const now = 1_700_000_000;
  try {
    const [target] = await db.insert(schema.targets).values({
      id: 1, name: "api", host: "api.example.test", createdAt: now - 3600,
      probeRevision: 1, sslRevision: 2, gfwRevision: 3,
    }).returning();
    const read = () => getTargetDiagnostics(target, now);
    const ssl = { targetId: 1, ts: now, revision: 2, valid: false };
    await db.insert(schema.sslChecks).values([
      { ...ssl, revision: 1, retrieved: true, fingerprint256: "old" },
      { ...ssl, ts: now + 1, retrieved: true, fingerprint256: "future" },
    ]);
    assert.equal((await read()).certificates.latest, undefined);
    await db.insert(schema.sslChecks).values({ ...ssl, status: "connection_error" });
    assert.equal((await read()).certificates.previous, null);

    await db.insert(schema.sslChecks).values([
      { ...ssl, status: "expired", retrieved: true, issuer: "CA", notAfter: now - 1, fingerprint256: "A" },
      { ...ssl, status: "connection_error" },
      { ...ssl, status: "connection_error", error: "timeout" },
    ]);
    const { latest, previous } = (await read()).certificates;
    assert.ok(latest);
    assert.equal(latest.error, "timeout");
    assert.equal(latest.notAfter, null);
    assert.deepEqual(previous, { ts: now, status: "expired", issuer: "CA", notAfter: now - 1, fingerprint256: "A" });

    const renewed = { ...ssl, status: "valid" as const, valid: true, retrieved: true, fingerprint256: "B" };
    await db.insert(schema.sslChecks).values(renewed);
    assert.equal((await read()).certificates.previous?.fingerprint256, "A");
    await db.insert(schema.sslChecks).values(renewed);
    assert.equal((await read()).certificates.previous, null);
    await db.insert(schema.sslChecks).values({ ...renewed, fingerprint256: null });
    assert.equal((await read()).certificates.previous, null);
    await db.insert(schema.sslChecks).values(renewed);
    assert.equal((await read()).certificates.previous, null);

    const gfw = { targetId: 1, revision: 3, ts: now, verdict: "unknown" };
    await db.insert(schema.gfwChecks).values([
      { ...gfw, verdict: "ok" }, { ...gfw, nodeId: "remote" }, { ...gfw, revision: 2 }, { ...gfw, ts: now + 1 },
    ]);
    await db.insert(schema.incidents).values({ targetId: 1, startedAt: now - 300, kind: "down", summary: "首次失败" });
    await db.insert(schema.incidents).values(Array.from({ length: 11 }, (_, i) => ({
      targetId: 1, kind: "ssl", startedAt: now - 200 + i, resolvedAt: now - 180 + i, summary: "历史证书事件",
    })));
    const details = await read();
    assert.equal(details.lastGfw?.verdict, "ok");
    assert.equal(details.incidentRows.length, 10);
    assert.ok(details.incidentRows.every((event) => event.kind === "ssl"));
    assert.equal(details.openDownIncidentRow?.summary, "首次失败");
  } finally {
    sqlite.close();
  }
});
