import cron from "node-cron";
import { eq } from "drizzle-orm";
import { db, dbReady, dbType, schema } from "@/lib/db";
import { runGfwCycle } from "@/lib/jobs/gfw";
import { primeHostMetrics, runHostMetricsCycle } from "@/lib/jobs/host";
import { runHostAlertCheck } from "@/lib/jobs/host-alert";
import { ensureInitialBackup, runBackupCycle } from "@/lib/jobs/backup";
import { runMaintenance } from "@/lib/jobs/maintenance";
import { runProbeCycle } from "@/lib/jobs/probe";
import { runRoutesCycle } from "@/lib/jobs/routes";
import { runSslCycle } from "@/lib/jobs/ssl";
import {
  type JobName,
  recordJobFailed,
  recordJobStarted,
  recordJobSucceeded,
  recordServiceHeartbeat,
} from "@/lib/health";

async function runJob(name: JobName, fn: () => unknown): Promise<void> {
  const startedAt = Math.floor(Date.now() / 1000);
  try {
    await recordJobStarted(name, startedAt);
  } catch (error) {
    console.error(`[job:${name}] 无法记录开始状态:`, error);
  }
  try {
    await fn();
    try {
      await recordJobSucceeded(name, startedAt);
    } catch (error) {
      console.error(`[job:${name}] 无法记录成功状态:`, error);
    }
  } catch (error) {
    try {
      await recordJobFailed(name, startedAt, error);
    } catch (recordError) {
      console.error(`[job:${name}] 无法记录失败状态:`, recordError);
    }
    console.error(`[job:${name}] 执行失败:`, error);
  }
}

async function heartbeat(): Promise<void> {
  try {
    await recordServiceHeartbeat("worker", { pid: process.pid, state: "running" });
    const now = Math.floor(Date.now() / 1000);
    await db.update(schema.probeNodes)
      .set({ lastSeenAt: now })
      .where(eq(schema.probeNodes.id, "__local__"));
  } catch (error) {
    console.error("[heartbeat] 写入失败:", error);
  }
}

async function main(): Promise<void> {
  // PG 模式下等待异步迁移完成，SQLite 同步初始化后该 promise 已 resolved
  await dbReady;

  await recordServiceHeartbeat("worker", { pid: process.pid, state: "starting" });
  console.log("[worker] 启动，先执行一轮完整探测…");
  await runJob("probe", runProbeCycle);
  await runJob("ssl", runSslCycle);
  await runJob("gfw", runGfwCycle);
  await runJob("maintenance", runMaintenance);
  // SQLite 在线备份（PG 使用 pg_dump / pg_basebackup，由 DBA 或外部脚本管理）
  const backupEnabled = process.env.BACKUP_ENABLED !== "false" && dbType === "sqlite";
  if (backupEnabled) await runJob("backup", ensureInitialBackup);
  // 采集器要两份样本才能算出 CPU 使用率和网速，先预热一份基线，
  // 这样第一条入库的主机指标就带真实数值而不是一行 NULL。
  await primeHostMetrics().catch((error) => {
    console.error("[job:host] 预热采集失败:", error);
  });
  heartbeat();

  // noOverlap：上一轮任务未结束时跳过本次触发，避免周期重叠导致重复开事件
  // 延迟探测：每 5 分钟
  cron.schedule("*/5 * * * *", () => runJob("probe", runProbeCycle), { noOverlap: true });
  // 首检和全量检查串行运行，防止重复开事件，也避免首检跨过 04:00 时跳过全量检查。
  let sslJob = Promise.resolve();
  function scheduleSslCheck(onlyUnchecked: boolean): Promise<void> {
    sslJob = sslJob.then(() => runJob(onlyUnchecked ? "ssl-initial" : "ssl", () => runSslCycle(onlyUnchecked)));
    return sslJob;
  }
  cron.schedule("0 4 * * *", () => scheduleSslCheck(false), { noOverlap: true });
  cron.schedule("*/5 * * * *", ({ date }) => {
    if (date.getHours() === 4 && date.getMinutes() === 0) return;
    return scheduleSslCheck(true);
  }, { noOverlap: true });
  // 被墙启发式检测：每 30 分钟
  cron.schedule("*/30 * * * *", () => runJob("gfw", runGfwCycle), { noOverlap: true });
  // 三网/亚太参考节点延迟：每 6 小时
  cron.schedule("0 */6 * * *", () => runJob("routes", runRoutesCycle), { noOverlap: true });
  // 主机资源指标：每分钟
  cron.schedule("* * * * *", () => runJob("host", runHostMetricsCycle), { noOverlap: true });
  // 主机指标阈值告警：每分钟（在采集之后调度，先采集再告警）
  cron.schedule("* * * * *", () => runJob("host-alert", runHostAlertCheck), { noOverlap: true });
  // 数据清理：每小时第 5 分钟
  cron.schedule("5 * * * *", () => runJob("maintenance", runMaintenance), { noOverlap: true });
  // SQLite 在线备份：默认每日 03:00，可通过环境变量调整或关闭。
  // PG 使用 pg_dump / pg_basebackup，由 DBA 或外部脚本管理。
  if (backupEnabled) {
    const backupCron = process.env.BACKUP_CRON?.trim() || "0 3 * * *";
    if (cron.validate(backupCron)) {
      cron.schedule(backupCron, () => runJob("backup", runBackupCycle), { noOverlap: true });
    } else {
      console.error(`[backup] BACKUP_CRON 无效，已跳过定时备份：${backupCron}`);
    }
  }
  // worker 存活心跳：供健康接口和容器健康检查识别调度进程卡死/退出。
  cron.schedule(
    "* * * * *",
    heartbeat,
    { noOverlap: true },
  );

  console.log(
    "[worker] 调度完成：探测与 SSL 首检 */5min，SSL 全量检查每日 04:00，被墙 */30min，三网 */6h，主机指标 */1min，主机告警 */1min，维护每小时，备份每日 03:00",
  );
}

main().catch((err) => {
  console.error("[worker] 启动失败:", err);
  process.exit(1);
});

function shutdown() {
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
