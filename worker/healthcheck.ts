import { assertDatabaseHealthy, getWorkerHealth } from "@/lib/health";

(async () => {
  try {
    await assertDatabaseHealthy();
    const worker = await getWorkerHealth();
    if (worker.status !== "healthy") {
      console.error(`[healthcheck] worker ${worker.status}, age=${worker.ageSeconds ?? "unknown"}s`);
      process.exit(1);
    }
    if (worker.consecutiveFailures >= 3) {
      console.error(
        `[healthcheck] ${worker.failingJobs} 个任务持续失败，最大连续失败 ${worker.consecutiveFailures} 次`,
      );
      process.exit(1);
    }
  } catch (err) {
    console.error("[healthcheck] database unavailable:", err);
    process.exit(1);
  }
})();
