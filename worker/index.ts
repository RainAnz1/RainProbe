import cron from "node-cron";
import { runGfwCycle } from "@/lib/jobs/gfw";
import { ensureInitialBackup, runBackupCycle } from "@/lib/jobs/backup";
import { runMaintenance } from "@/lib/jobs/maintenance";
import { runProbeCycle } from "@/lib/jobs/probe";
import { runRoutesCycle } from "@/lib/jobs/routes";
import { runSslCycle } from "@/lib/jobs/ssl";
import { recordServiceHeartbeat } from "@/lib/health";

async function safe(name: string, fn: () => unknown): Promise<void> {
  try {
    await fn();
  } catch (err) {
    console.error(`[job:${name}] 执行失败:`, err);
  }
}

async function main(): Promise<void> {
  recordServiceHeartbeat("worker", { pid: process.pid, state: "starting" });
  console.log("[worker] 启动，先执行一轮完整探测…");
  await safe("probe", runProbeCycle);
  await safe("ssl", runSslCycle);
  await safe("gfw", runGfwCycle);
  await safe("maintenance", runMaintenance);
  if (process.env.BACKUP_ENABLED !== "false") await safe("backup", ensureInitialBackup);
  recordServiceHeartbeat("worker", { pid: process.pid, state: "running" });

  // noOverlap：上一轮任务未结束时跳过本次触发，避免周期重叠导致重复开事件
  // 延迟探测：每 5 分钟
  cron.schedule("*/5 * * * *", () => safe("probe", runProbeCycle), { noOverlap: true });
  // SSL 证书检查：每日 04:00（容器本地时区）
  cron.schedule("0 4 * * *", () => safe("ssl", runSslCycle), { noOverlap: true });
  // 被墙启发式检测：每 30 分钟
  cron.schedule("*/30 * * * *", () => safe("gfw", runGfwCycle), { noOverlap: true });
  // 三网/亚太参考节点延迟：每 6 小时
  cron.schedule("0 */6 * * *", () => safe("routes", runRoutesCycle), { noOverlap: true });
  // 数据清理：每小时第 5 分钟
  cron.schedule("5 * * * *", () => safe("maintenance", runMaintenance), { noOverlap: true });
  // SQLite 在线备份：默认每日 03:00，可通过环境变量调整或关闭。
  if (process.env.BACKUP_ENABLED !== "false") {
    const backupCron = process.env.BACKUP_CRON?.trim() || "0 3 * * *";
    if (cron.validate(backupCron)) {
      cron.schedule(backupCron, () => safe("backup", runBackupCycle), { noOverlap: true });
    } else {
      console.error(`[backup] BACKUP_CRON 无效，已跳过定时备份：${backupCron}`);
    }
  }
  // worker 存活心跳：供健康接口和容器健康检查识别调度进程卡死/退出。
  cron.schedule(
    "* * * * *",
    () => safe("heartbeat", () => recordServiceHeartbeat("worker", { pid: process.pid, state: "running" })),
    { noOverlap: true },
  );

  console.log(
    "[worker] 调度完成：探测 */5min，SSL 每日 04:00，被墙 */30min，三网 */6h，维护每小时，备份每日 03:00",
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
