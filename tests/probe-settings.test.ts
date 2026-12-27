import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const directory = mkdtempSync(join(tmpdir(), "server-ssl-probe-settings-"));
const adminToken = "probe-settings-test-token";
process.env.DATABASE_TYPE = "sqlite";
process.env.DATA_DIR = directory;
process.env.AUTH_ENABLED = "true";
process.env.ADMIN_TOKEN = adminToken;
after(() => rmSync(directory, { recursive: true, force: true }));

function request(method: string, value?: unknown, asAdmin = true) {
  return new Request("http://localhost/api/admin/probe-settings", {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(asAdmin ? { Authorization: `Bearer ${adminToken}` } : {}),
    },
    body: value === undefined ? undefined : JSON.stringify(value),
  });
}

test("探测间隔默认 5 分钟，管理员才可保存，拒绝越界和非整数", async () => {
  const { GET, PUT } = await import("@/app/api/admin/probe-settings/route");
  const { readProbeSettings } = await import("@/lib/probe-settings");
  assert.deepEqual(await (await GET(request("GET"))).json(), { intervalMinutes: 5 });
  assert.equal((await PUT(request("PUT", { intervalMinutes: 10 }, false))).status, 401);
  for (const intervalMinutes of [0, -1, 2.5, "15", null, 1441]) {
    assert.equal((await PUT(request("PUT", { intervalMinutes }))).status, 400);
  }
  assert.equal((await PUT(request("PUT", { intervalMinutes: 10 }))).status, 200);
  assert.deepEqual(readProbeSettings(), { intervalMinutes: 10 });
  assert.deepEqual(await (await GET(request("GET"))).json(), { intervalMinutes: 10 });
});

test("后台根据当前间隔执行，延长和缩短时应用新值", async () => {
  const { saveProbeSettings } = await import("@/lib/probe-settings");
  const { createProbeScheduler } = await import("@/lib/jobs/probe-scheduler");
  const minute = 60_000;
  let elapsed = 0;
  let runs = 0;
  const tick = createProbeScheduler(async () => { runs++; }, () => elapsed);
  await saveProbeSettings({ intervalMinutes: 5 });
  await tick();

  elapsed = 5 * minute - 1;
  await tick();
  assert.equal(runs, 1);
  elapsed++;
  await tick();
  assert.equal(runs, 2);

  await saveProbeSettings({ intervalMinutes: 11 });
  elapsed = 15 * minute;
  await tick();
  assert.equal(runs, 2);

  await saveProbeSettings({ intervalMinutes: 2 });
  await tick();
  await tick();
  assert.equal(runs, 3);
});

test("系统调度按当前间隔判断探测是否逾期", async () => {
  const { saveProbeSettings } = await import("@/lib/probe-settings");
  const { getJobHealth, recordJobSucceeded } = await import("@/lib/health");
  await saveProbeSettings({ intervalMinutes: 15 });
  await recordJobSucceeded("probe", 1_000, 1_001);
  const probe = (await getJobHealth(1_001 + 15 * 60)).find((job) => job.name === "probe");
  assert.equal(probe?.schedule, "每 15 分钟");
  assert.equal(probe?.status, "healthy");
  assert.equal((await getJobHealth(1_001 + 20 * 60)).find((job) => job.name === "probe")?.status, "overdue");
});

test("探测间隔已到但上一轮仍在执行时不会重叠", async () => {
  const { saveProbeSettings } = await import("@/lib/probe-settings");
  const { createProbeScheduler } = await import("@/lib/jobs/probe-scheduler");
  await saveProbeSettings({ intervalMinutes: 1 });
  let elapsed = 0;
  let runs = 0;
  let finish!: () => void;
  const job = new Promise<void>((resolve) => { finish = resolve; });
  const tick = createProbeScheduler(() => {
    runs++;
    return job;
  }, () => elapsed);

  const first = tick();
  elapsed = 2 * 60_000;
  await tick();
  assert.equal(runs, 1);
  finish();
  await first;
  await tick();
  assert.equal(runs, 2);
});
