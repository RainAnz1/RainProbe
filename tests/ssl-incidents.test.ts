import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import tls from "node:tls";

test("临期期间 TLS 断连保留原事件，同档不重复、跨档仍提醒、续签才恢复", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "rainprobe-ssl-incidents-"));
  process.env.DATA_DIR = dir;
  process.env.DATABASE_TYPE = "sqlite";
  for (const key of Object.keys(process.env)) if (key.startsWith("ALERT_")) delete process.env[key];
  process.env.ALERT_FEISHU_WEBHOOK_URL = "https://feishu.example.invalid/hook";
  const { db, schema, sqlite } = await import("@/lib/db");
  t.after(() => {
    sqlite?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { runSslCycle } = await import("@/lib/jobs/ssl");
  const day = 86_400_000;
  const start = Date.parse("2026-11-20T08:00:00Z");
  let now = start;
  let expires = start + 14 * day;
  let reachable = true;
  const messages: string[] = [];
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    messages.push(String(init?.body));
    return Response.json({ code: 0 });
  });
  t.mock.method(tls, "connect", () => {
    if (!reachable) throw new Error("timeout");
    const socket = Object.assign(new EventEmitter(), {
      setTimeout() {},
      destroy() {},
      authorized: true,
      getPeerCertificate: () => ({
        raw: Buffer.from("fixture"),
        valid_from: new Date(start - day).toUTCString(),
        valid_to: new Date(expires).toUTCString(),
        subjectaltname: "DNS:site.example.test",
        subject: { CN: "site.example.test" },
        issuer: { CN: "Test CA" },
      }),
    });
    queueMicrotask(() => socket.emit("secureConnect"));
    return socket;
  });
  await db.insert(schema.targets).values({ name: "站点", host: "site.example.test", createdAt: start / 1000 });
  await runSslCycle(true);
  const [original] = await db.select().from(schema.incidents);
  assert.match(messages[0], /证书 14 天内到期/);

  now += 2 * day;
  reachable = false;
  await runSslCycle(true);
  assert.deepEqual(await db.select().from(schema.incidents), [original]);
  assert.match(messages[1], /TLS 连接失败/);
  assert.doesNotMatch(messages[1], /持续时间|起始时间/);
  const checks = await db.select().from(schema.sslChecks).orderBy(schema.sslChecks.id);
  assert.equal(checks[1].status, "connection_error");
  assert.equal(checks[1].retrieved, false);

  now += 5 * 60_000;
  reachable = true;
  await runSslCycle(true);
  assert.equal(messages.length, 2);
  assert.deepEqual(await db.select().from(schema.incidents), [{ ...original, summary: "SSL 证书剩余 12 天" }]);

  now = start + 7 * day;
  await runSslCycle(true);
  assert.match(messages[2], /证书 7 天内到期/);
  now += 5 * 60_000;
  expires = now + 90 * day;
  await runSslCycle(true);
  await runSslCycle(true);
  assert.equal(messages.length, 4);
  assert.match(messages[3], /证书临期告警已恢复/);
  const [closed] = await db.select().from(schema.incidents);
  assert.equal(closed.id, original.id);
  assert.equal(closed.resolvedAt, now / 1000);
  const events = await db.select().from(schema.notificationOutbox).orderBy(schema.notificationOutbox.id);
  assert.deepEqual(events.map((event) => event.action), ["open", "open", "open", "resolved"]);
  assert.ok(events.every((event) => event.incidentId === original.id));
});
