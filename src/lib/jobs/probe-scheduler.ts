import { readProbeSettings } from "@/lib/probe-settings";

/** Worker 启动时执行首轮，之后根据最近一轮的起始时间和当前设置决定是否执行。 */
export function createProbeScheduler(
  runProbe: () => Promise<void>,
  nowMs = () => performance.now(),
): () => Promise<void> {
  let lastStartedAt: number | undefined;
  let running = false;
  return async () => {
    if (running) return;
    const now = nowMs();
    const intervalMs = readProbeSettings().intervalMinutes * 60_000;
    if (lastStartedAt !== undefined && now - lastStartedAt < intervalMs) return;
    lastStartedAt = now;
    running = true;
    try {
      await runProbe();
    } finally {
      running = false;
    }
  };
}
