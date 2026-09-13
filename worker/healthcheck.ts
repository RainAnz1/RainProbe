import { assertDatabaseHealthy, getWorkerHealth } from "@/lib/health";

try {
  assertDatabaseHealthy();
  const worker = getWorkerHealth();
  if (worker.status !== "healthy") {
    console.error(`[healthcheck] worker ${worker.status}, age=${worker.ageSeconds ?? "unknown"}s`);
    process.exit(1);
  }
} catch (err) {
  console.error("[healthcheck] database unavailable:", err);
  process.exit(1);
}
