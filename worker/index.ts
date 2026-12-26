import cron from "node-cron";
import { dbReady } from "@/lib/db";
import { runGfwCycle } from "@/lib/jobs/gfw";
import { runMaintenance } from "@/lib/jobs/maintenance";
import { createProbeScheduler } from "@/lib/jobs/probe-scheduler";
import { runProbeCycle } from "@/lib/jobs/probe";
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
    console.error(`[job:${name}] 执行失败:`, error instanceof AggregateError ? error.message : error);
  }
}

async function heartbeat(): Promise<void> {
  try {
    await recordServiceHeartbeat("worker", { pid: process.pid, state: "running" });
  } catch (error) {
    console.error("[heartbeat] 写入失败:", error);
  }
}

async function main(): Promise<void> {
  // PG 模式下等待异步迁移完成，SQLite 同步初始化后该 promise 已 resolved
  await dbReady;

  await recordServiceHeartbeat("worker", { pid: process.pid, state: "starting" });
  console.log("[worker] 启动，先执行一轮完整探测…");
  // 首轮 SSL 和可达性检查可能耗时数分钟，期间心跳和可用性探测照常运行。
  cron.schedule("* * * * *", heartbeat, { noOverlap: true });
  // 首轮与定时触发共用同一调度器，上一轮尚未结束时不会重入。
  const checkProbe = createProbeScheduler(() => runJob("probe", runProbeCycle));
  cron.schedule("*/5 * * * * *", checkProbe);
  await checkProbe();
  await runJob("ssl", runSslCycle);
  await runJob("gfw", runGfwCycle);
  await runJob("maintenance", runMaintenance);
  await heartbeat();

  // 首检和全量检查串行运行，防止重复开事件，也避免首检跨过 04:00 时跳过全量检查。
  let sslJob = Promise.resolve();
  function scheduleSslCheck(onlyNewOrOpen: boolean): Promise<void> {
    sslJob = sslJob.then(() => runJob(onlyNewOrOpen ? "ssl-initial" : "ssl", () => runSslCycle(onlyNewOrOpen)));
    return sslJob;
  }
  cron.schedule("0 4 * * *", () => scheduleSslCheck(false), { noOverlap: true });
  cron.schedule("*/5 * * * *", ({ date }) => {
    if (date.getHours() === 4 && date.getMinutes() === 0) return;
    return scheduleSslCheck(true);
  }, { noOverlap: true });
  // 被墙启发式检测：每 30 分钟
  cron.schedule("*/30 * * * *", () => runJob("gfw", runGfwCycle), { noOverlap: true });
  // 数据清理：每小时第 5 分钟
  cron.schedule("5 * * * *", () => runJob("maintenance", runMaintenance), { noOverlap: true });

  console.log(
    "[worker] 调度完成：可用性按面板间隔，SSL 首检与复查每 5 分钟，SSL 全量每日 04:00，被墙辅助检查每 30 分钟，维护每小时",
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
