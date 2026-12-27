import assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq, like } from "drizzle-orm";

// 动态导入前隔离数据库和通知渠道，避免继承部署环境中的 PostgreSQL 或真实机器人。
const dataDir = mkdtempSync(path.join(tmpdir(), "server-ssl-escalation-"));
process.env.DATABASE_TYPE = "sqlite";
process.env.DATA_DIR = dataDir;
for (const key of Object.keys(process.env)) if (key.startsWith("ALERT_")) delete process.env[key];

import {
  DEFAULT_ESCALATION_STEPS_MIN,
  escalationLevelFor,
  formatEscalationSteps,
  globalEscalationSteps,
  parseEscalationSteps,
  resolveEscalationSteps,
} from "@/lib/alert-rules";

describe("升级阶梯解析", () => {
  test("空值表示未设置", () => {
    for (const raw of [undefined, null, "", "   "]) {
      const parsed = parseEscalationSteps(raw);
      assert.equal(parsed.ok, true);
      assert.deepEqual(parsed.ok && parsed.value, []);
    }
  });

  test("接受逗号、全角逗号和空格分隔", () => {
    for (const raw of ["30,120,360", "30，120，360", " 30 , 120 360 "]) {
      const parsed = parseEscalationSteps(raw);
      assert.equal(parsed.ok, true);
      assert.deepEqual(parsed.ok && parsed.value, [30, 120, 360]);
    }
  });

  test("必须严格递增", () => {
    for (const raw of ["120,30", "30,30"]) {
      const parsed = parseEscalationSteps(raw);
      assert.equal(parsed.ok, false);
      assert.match(parsed.ok ? "" : parsed.error, /严格递增/);
    }
  });

  test("拒绝非整数、越界和过多级数", () => {
    assert.equal(parseEscalationSteps("30.5").ok, false);
    assert.equal(parseEscalationSteps("abc").ok, false);
    assert.equal(parseEscalationSteps("0").ok, false);
    assert.equal(parseEscalationSteps("-5").ok, false);
    assert.equal(parseEscalationSteps("10081").ok, false);
    assert.equal(parseEscalationSteps("1,2,3,4,5,6").ok, false);
    assert.equal(parseEscalationSteps("1,2,3,4,5").ok, true);
    assert.equal(parseEscalationSteps("10080").ok, true);
  });

  test("格式化回写为逗号分隔", () => {
    assert.equal(formatEscalationSteps([15, 60, 180]), "15,60,180");
    assert.equal(formatEscalationSteps([]), "");
  });
});

describe("全局默认阶梯", () => {
  const original = process.env.ALERT_ESCALATION_STEPS;
  const restore = () => {
    if (original === undefined) delete process.env.ALERT_ESCALATION_STEPS;
    else process.env.ALERT_ESCALATION_STEPS = original;
  };

  test("未设置环境变量时使用内置默认", () => {
    delete process.env.ALERT_ESCALATION_STEPS;
    try {
      assert.deepEqual(globalEscalationSteps(), DEFAULT_ESCALATION_STEPS_MIN);
    } finally {
      restore();
    }
  });

  test("显式留空关闭默认升级，保留目标自定义阶梯", () => {
    process.env.ALERT_ESCALATION_STEPS = "";
    try {
      assert.deepEqual(globalEscalationSteps(), []);
      assert.deepEqual(resolveEscalationSteps({ alertEscalationEnabled: true, alertEscalationSteps: null }), []);
      assert.deepEqual(resolveEscalationSteps({ alertEscalationEnabled: true, alertEscalationSteps: "60" }), [60]);
    } finally {
      restore();
    }
  });

  test("非法配置回退到内置默认，不影响告警主流程", () => {
    process.env.ALERT_ESCALATION_STEPS = "360,30,not-a-number";
    try {
      assert.deepEqual(globalEscalationSteps(), DEFAULT_ESCALATION_STEPS_MIN);
    } finally {
      restore();
    }
  });
});

describe("每目标阶梯覆盖", () => {
  const globalSteps = [30, 120, 360];

  test("关闭升级开关时不产生任何等级", () => {
    const steps = resolveEscalationSteps(
      { alertEscalationEnabled: false, alertEscalationSteps: "15,60" },
      globalSteps,
    );
    assert.deepEqual(steps, []);
  });

  test("留空时回退到全局默认", () => {
    for (const raw of [null, "", "  "]) {
      const steps = resolveEscalationSteps(
        { alertEscalationEnabled: true, alertEscalationSteps: raw },
        globalSteps,
      );
      assert.deepEqual(steps, globalSteps);
    }
  });

  test("填写时覆盖全局默认", () => {
    const steps = resolveEscalationSteps(
      { alertEscalationEnabled: true, alertEscalationSteps: "15,60,180" },
      globalSteps,
    );
    assert.deepEqual(steps, [15, 60, 180]);
  });

  test("历史非法数据回退到全局默认而不是崩溃", () => {
    const steps = resolveEscalationSteps(
      { alertEscalationEnabled: true, alertEscalationSteps: "bad,data" },
      globalSteps,
    );
    assert.deepEqual(steps, globalSteps);
  });
});

describe("升级等级计算", () => {
  const steps = [30, 120, 360];

  test("未达到首级返回 0", () => {
    assert.equal(escalationLevelFor(0, steps), 0);
    assert.equal(escalationLevelFor(29 * 60, steps), 0);
  });

  test("恰好到达阶梯即触发该级", () => {
    assert.equal(escalationLevelFor(30 * 60, steps), 1);
    assert.equal(escalationLevelFor(120 * 60, steps), 2);
    assert.equal(escalationLevelFor(360 * 60, steps), 3);
  });

  test("只返回已跨过的最高等级，并在末级封顶", () => {
    assert.equal(escalationLevelFor(119 * 60, steps), 1);
    assert.equal(escalationLevelFor(359 * 60, steps), 2);
    assert.equal(escalationLevelFor(10 * 86_400, steps), 3);
  });

  test("空阶梯永远不升级", () => {
    assert.equal(escalationLevelFor(10 * 86_400, []), 0);
  });
});

describe("持续故障升级通知落库", () => {
  type DbModule = typeof import("@/lib/db");
  let db: DbModule["db"];
  let schema: DbModule["schema"];
  let reconcileDownIncident: typeof import("@/lib/jobs/probe")["reconcileDownIncident"];

  before(async () => {
    // 指向不可达地址，保证发送必然失败但仍写入发送记录，便于断言去重键
    process.env.ALERT_WEBHOOK_URL = "http://127.0.0.1:9/hook";
    delete process.env.ALERT_ESCALATION_STEPS;
    const dbMod = await import("@/lib/db");
    assert.ok(dbMod.sqlite && path.dirname(dbMod.sqlite.name) === dataDir);
    db = dbMod.db;
    schema = dbMod.schema;
    reconcileDownIncident = (await import("@/lib/jobs/probe")).reconcileDownIncident;
  });

  function insertTarget(
    name: string,
    overrides: Partial<{
      alertEscalationEnabled: boolean;
      alertEscalationSteps: string | null;
      maintenanceUntil: number | null;
      alertsEnabled: boolean;
    }> = {},
  ) {
    const now = Math.floor(Date.now() / 1000);
    const result = db
      .insert(schema.targets)
      .values({
        name,
        host: "escalation.test",
        port: 443,
        kind: "domain",
        groupName: "",
        checkMethod: "tcp",
        enabled: true,
        sslMonitor: false,
        createdAt: now,
        ...overrides,
      })
      .run();
    const id = Number(result.lastInsertRowid);
    return db.select().from(schema.targets).where(eq(schema.targets.id, id)).get()!;
  }

  function insertFailingProbes(targetId: number, now: number) {
    for (const offset of [30, 20, 10]) {
      db.insert(schema.probeResults)
        .values({
          targetId,
          ts: now - offset,
          method: "tcp",
          ok: false,
          latencyMs: null,
          error: "timeout",
        })
        .run();
    }
  }

  function openIncident(targetId: number) {
    return db
      .select()
      .from(schema.incidents)
      .where(and(eq(schema.incidents.targetId, targetId), eq(schema.incidents.kind, "down")))
      .get()!;
  }

  function backdateIncident(incidentId: number, ageMin: number) {
    db.update(schema.incidents)
      .set({ startedAt: Math.floor(Date.now() / 1000) - ageMin * 60 })
      .where(eq(schema.incidents.id, incidentId))
      .run();
  }

  function escalationLogs(incidentId: number) {
    return db
      .select()
      .from(schema.alertsLog)
      .where(like(schema.alertsLog.dedupKey, `down:escalate:${incidentId}:%`))
      .all();
  }

  /** 清掉退避记录，让下一轮可以重新尝试发送（模拟重试窗口到期）。 */
  function clearBackoff() {
    db.update(schema.alertsLog).set({ nextRetryAt: 0 }).run();
  }

  test("新建事件当轮不升级", async () => {
    const now = Math.floor(Date.now() / 1000);
    const target = insertTarget("fresh-incident");
    insertFailingProbes(target.id, now);
    await reconcileDownIncident(target);

    const incident = openIncident(target.id);
    assert.equal(escalationLogs(incident.id).length, 0);
  });

  test("跨过阶梯后按等级升级，同一等级不重复通知", async () => {
    const now = Math.floor(Date.now() / 1000);
    const target = insertTarget("ladder", { alertEscalationSteps: "30,120,360" });
    insertFailingProbes(target.id, now);
    await reconcileDownIncident(target);
    const incident = openIncident(target.id);

    // 故障 45 分钟：触发 L1
    backdateIncident(incident.id, 45);
    await reconcileDownIncident(target);
    const afterL1 = escalationLogs(incident.id);
    assert.equal(afterL1.length, 1);
    assert.equal(afterL1[0].dedupKey, `down:escalate:${incident.id}:L1`);

    // 仍在 L1 区间：沿用现有按渠道去重/退避，退避窗口内不再发送
    await reconcileDownIncident(target);
    assert.equal(escalationLogs(incident.id).length, 1);

    // 故障 130 分钟：触发 L2，且不会补发 L1
    backdateIncident(incident.id, 130);
    await reconcileDownIncident(target);
    const afterL2 = escalationLogs(incident.id);
    assert.equal(afterL2.length, 2);
    assert.ok(afterL2.some((row) => row.dedupKey === `down:escalate:${incident.id}:L2`));
    assert.equal(
      afterL2.filter((row) => row.dedupKey === `down:escalate:${incident.id}:L1`).length,
      1,
    );
  });

  test("维护窗口内不会发出升级通知", async () => {
    const now = Math.floor(Date.now() / 1000);
    const target = insertTarget("in-maintenance", {
      alertEscalationSteps: "30",
      maintenanceUntil: now + 3600,
    });
    insertFailingProbes(target.id, now);
    await reconcileDownIncident(target);
    const incident = openIncident(target.id);

    backdateIncident(incident.id, 600);
    await reconcileDownIncident(target);
    assert.equal(escalationLogs(incident.id).length, 0);
  });

  test("长时间维护结束后只补发最高等级，不补发一串低等级", async () => {
    const now = Math.floor(Date.now() / 1000);
    const target = insertTarget("after-maintenance", { alertEscalationSteps: "30,120,360" });
    insertFailingProbes(target.id, now);
    await reconcileDownIncident(target);
    const incident = openIncident(target.id);

    // 事件已持续 10 小时，跨过全部三级
    backdateIncident(incident.id, 600);
    await reconcileDownIncident(target);
    const logs = escalationLogs(incident.id);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].dedupKey, `down:escalate:${incident.id}:L3`);
  });

  test("关闭升级开关的目标不产生升级通知", async () => {
    const now = Math.floor(Date.now() / 1000);
    const target = insertTarget("escalation-off", { alertEscalationEnabled: false });
    insertFailingProbes(target.id, now);
    await reconcileDownIncident(target);
    const incident = openIncident(target.id);

    backdateIncident(incident.id, 600);
    await reconcileDownIncident(target);
    assert.equal(escalationLogs(incident.id).length, 0);
  });

  test("关闭目标告警总开关时不产生升级通知", async () => {
    const now = Math.floor(Date.now() / 1000);
    const target = insertTarget("alerts-off", { alertsEnabled: false, alertEscalationSteps: "30" });
    insertFailingProbes(target.id, now);
    await reconcileDownIncident(target);
    const incident = openIncident(target.id);

    backdateIncident(incident.id, 600);
    await reconcileDownIncident(target);
    assert.equal(escalationLogs(incident.id).length, 0);
  });

  test("升级通知失败会记录 attempt 与重试时间", async () => {
    const now = Math.floor(Date.now() / 1000);
    const target = insertTarget("retryable", { alertEscalationSteps: "30" });
    insertFailingProbes(target.id, now);
    await reconcileDownIncident(target);
    const incident = openIncident(target.id);

    backdateIncident(incident.id, 45);
    clearBackoff();
    await reconcileDownIncident(target);
    const [first] = escalationLogs(incident.id);
    assert.equal(first.ok, false);
    assert.equal(first.attempt, 1);
    assert.ok(first.nextRetryAt && first.nextRetryAt > 0);

    // 退避到期后自动重试同一等级，attempt 递增
    clearBackoff();
    await reconcileDownIncident(target);
    const rows = escalationLogs(incident.id);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].attempt, 2);
  });
});
