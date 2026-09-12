import assert from "node:assert/strict";
import { before, test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";

// 必须在动态导入 db 模块之前设置 DATA_DIR（模块初始化时读取一次）
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "server-ssl-reconcile-"));

type DbModule = typeof import("@/lib/db");
type ProbeModule = typeof import("@/lib/jobs/probe");

let db: DbModule["db"];
let schema: DbModule["schema"];
let reconcileDownIncidents: ProbeModule["reconcileDownIncidents"];

before(async () => {
  const dbMod = await import("@/lib/db");
  db = dbMod.db;
  schema = dbMod.schema;
  reconcileDownIncidents = (await import("@/lib/jobs/probe")).reconcileDownIncidents;
});

function insertTarget(enabled: boolean, name: string): number {
  const now = Math.floor(Date.now() / 1000);
  const r = db
    .insert(schema.targets)
    .values({
      name,
      host: "example.com",
      port: 443,
      kind: "domain",
      groupName: "",
      checkMethod: "tcp",
      enabled,
      sslMonitor: true,
      createdAt: now,
    })
    .run();
  return Number(r.lastInsertRowid);
}

function insertProbe(targetId: number, ts: number, ok: boolean): void {
  db.insert(schema.probeResults)
    .values({
      targetId,
      ts,
      method: "tcp",
      ok,
      latencyMs: ok ? 10 : null,
      error: ok ? null : "timeout",
    })
    .run();
}

function openIncidents(targetId: number) {
  return db.select().from(schema.incidents).where(eq(schema.incidents.targetId, targetId)).all();
}

test("宕机事件：开启一次、不重复开启、恢复后关闭", async () => {
  const now = Math.floor(Date.now() / 1000);
  const id = insertTarget(true, "down-up");
  insertProbe(id, now - 30, false);
  insertProbe(id, now - 20, false);
  insertProbe(id, now - 10, false);

  await reconcileDownIncidents();
  await reconcileDownIncidents(); // 事件已存在，不应重复开启

  const afterDown = openIncidents(id);
  assert.equal(afterDown.length, 1);
  assert.equal(afterDown[0].kind, "down");
  assert.equal(afterDown[0].resolvedAt, null);

  insertProbe(id, now, true);
  await reconcileDownIncidents();

  const afterUp = openIncidents(id);
  assert.equal(afterUp.length, 1);
  assert.ok(afterUp[0].resolvedAt !== null);
});

test("两次失败不触发宕机（阈值为连续 3 次）", async () => {
  const now = Math.floor(Date.now() / 1000);
  const id = insertTarget(true, "two-fails");
  insertProbe(id, now - 20, false);
  insertProbe(id, now - 10, false);

  await reconcileDownIncidents();

  assert.equal(openIncidents(id).length, 0);
});

test("已停用目标不参与事件判定", async () => {
  const now = Math.floor(Date.now() / 1000);
  const id = insertTarget(false, "disabled");
  insertProbe(id, now - 30, false);
  insertProbe(id, now - 20, false);
  insertProbe(id, now - 10, false);

  await reconcileDownIncidents();

  assert.equal(openIncidents(id).length, 0);
});
