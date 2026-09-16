import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { before, test } from "node:test";

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "server-ssl-sla-"));

type DbModule = typeof import("@/lib/db");
type StatusPageModule = typeof import("@/lib/status-page");

let db: DbModule["db"];
let schema: DbModule["schema"];
let statusPage: StatusPageModule;

before(async () => {
  const dbMod = await import("@/lib/db");
  db = dbMod.db;
  schema = dbMod.schema;
  statusPage = await import("@/lib/status-page");
});

test("getStatusPageReport: 无数据时返回 null 可用率", async () => {
  const now = Math.floor(Date.now() / 1000);

  await db.insert(schema.targets)
    .values({
      name: "sla-test",
      host: "example.com",
      publicEnabled: true,
      publicName: "SLA 目标",
      createdAt: now,
    });

  const report = await statusPage.getStatusPageReport("7d", now);
  assert.equal(report.period, "7d");
  assert.equal(report.entries.length, 1);
  assert.equal(report.entries[0].name, "SLA 目标");
  assert.equal(report.entries[0].uptimePct, null);
  assert.equal(report.entries[0].incidentCount, 0);
  assert.equal(report.entries[0].totalDowntimeMin, 0);
  assert.equal(report.entries[0].mttrMin, null);
});

test("getStatusPageReport: 可用率计算正确", async () => {
  const now = Math.floor(Date.now() / 1000);

  await db.insert(schema.probeResults)
    .values([
      { targetId: 1, ts: now - 60, method: "tcp", ok: true },
      { targetId: 1, ts: now - 120, method: "tcp", ok: true },
      { targetId: 1, ts: now - 180, method: "tcp", ok: false },
      { targetId: 1, ts: now - 240, method: "tcp", ok: true },
    ]);

  const report = await statusPage.getStatusPageReport("7d", now);
  assert.equal(report.entries[0].uptimePct, 75);
});

test("getStatusPageReport: 故障次数和停机时长", async () => {
  const now = Math.floor(Date.now() / 1000);

  await db.insert(schema.incidents)
    .values([
      {
        targetId: 1,
        kind: "down",
        summary: "故障1",
        startedAt: now - 3600,
        resolvedAt: now - 1800,
      },
      {
        targetId: 1,
        kind: "down",
        summary: "故障2",
        startedAt: now - 600,
        resolvedAt: now - 300,
      },
    ]);

  const report = await statusPage.getStatusPageReport("7d", now);
  assert.equal(report.entries[0].incidentCount, 2);
  assert.equal(report.entries[0].totalDowntimeMin, 35);
  assert.equal(report.entries[0].mttrMin, 18);
});

test("getStatusPageReport: 只包含公开目标", async () => {
  const now = Math.floor(Date.now() / 1000);

  await db.insert(schema.targets)
    .values({
      name: "private-target",
      host: "private.example.com",
      publicEnabled: false,
      createdAt: now,
    });

  const report = await statusPage.getStatusPageReport("30d", now);
  const names = report.entries.map((e: { name: string }) => e.name);
  assert.ok(!names.includes("private-target"), "非公开目标不应出现在报表中");
});

test("getStatusPageReport: 报表不泄露 host/port/error", async () => {
  const now = Math.floor(Date.now() / 1000);
  const report = await statusPage.getStatusPageReport("30d", now);
  const payload = JSON.stringify(report);
  assert.ok(!payload.includes("example.com"), "报表不应泄露主机名");
  assert.ok(!payload.includes("host"), "报表不应包含 host 字段");
  assert.ok(!payload.includes("port"), "报表不应包含 port 字段");
  assert.ok(!payload.includes("error"), "报表不应包含 error 字段");
});
