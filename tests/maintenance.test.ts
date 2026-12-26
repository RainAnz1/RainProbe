import assert from "node:assert/strict";
import { before, test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";

// 必须在动态导入 db 模块之前设置 DATA_DIR（模块初始化时读取一次）
process.env.DATABASE_TYPE = "sqlite";
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "server-ssl-maint-"));

type DbModule = typeof import("@/lib/db");
type MaintenanceModule = typeof import("@/lib/jobs/maintenance");

let db: DbModule["db"];
let schema: DbModule["schema"];
let runMaintenance: MaintenanceModule["runMaintenance"];

const DAY = 86_400;

before(async () => {
  const dbMod = await import("@/lib/db");
  db = dbMod.db;
  schema = dbMod.schema;
  runMaintenance = (await import("@/lib/jobs/maintenance")).runMaintenance;
});

async function insertTarget(): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const [row] = await db
    .insert(schema.targets)
    .values({
      name: "t",
      host: "example.com",
      port: 443,
      kind: "domain",
      groupName: "",
      checkMethod: "tcp",
      enabled: true,
      sslMonitor: true,
      createdAt: now,
    })
    .returning({ id: schema.targets.id });
  return row.id;
}

test("runMaintenance: 清理过期数据，保留未恢复事件与近期数据", async () => {
  const now = Math.floor(Date.now() / 1000);
  const targetId = await insertTarget();

  await db.insert(schema.probeResults)
    .values([
      { targetId, ts: now, method: "tcp", ok: true, latencyMs: 10, error: null },
      { targetId, ts: now - 31 * DAY, method: "tcp", ok: true, latencyMs: 12, error: null },
    ]);
  await db.insert(schema.incidents)
    .values([
      {
        targetId,
        kind: "down",
        summary: "old resolved",
        startedAt: now - 100 * DAY,
        resolvedAt: now - 99 * DAY,
      },
      {
        targetId,
        kind: "down",
        summary: "old but open",
        startedAt: now - 100 * DAY,
        resolvedAt: null,
      },
    ]);
  await db.insert(schema.securityAuditLog)
    .values([
      { ts: now, eventType: "login_success", ok: true, clientIp: "127.0.0.1" },
      { ts: now - 181 * DAY, eventType: "login_failure", ok: false, clientIp: "127.0.0.1" },
    ]);

  await runMaintenance();

  const probes = await db
    .select()
    .from(schema.probeResults)
    .where(eq(schema.probeResults.targetId, targetId));
  assert.equal(probes.length, 1);

  const incidents = await db
    .select()
    .from(schema.incidents)
    .where(eq(schema.incidents.targetId, targetId));
  // 已恢复的过期事件被清理，未恢复的保留
  assert.equal(incidents.length, 1);
  assert.equal(incidents[0].resolvedAt, null);
  assert.equal((await db.select().from(schema.securityAuditLog)).length, 1);
});
