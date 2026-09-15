const env = process.env;

export const config = {
  serverUrl: required("AGENT_SERVER_URL"),
  token: required("AGENT_TOKEN"),
  probeIntervalSec: int("AGENT_PROBE_INTERVAL", 300),
  gfwIntervalSec: int("AGENT_GFW_INTERVAL", 1800),
  taskRefreshSec: int("AGENT_TASK_REFRESH_INTERVAL", 900),
  concurrency: int("AGENT_CONCURRENCY", 8),
};

function required(key: string): string {
  const v = env[key]?.trim();
  if (!v) {
    console.error(`[agent] 缺少环境变量 ${key}`);
    process.exit(1);
  }
  return v;
}

function int(key: string, fallback: number): number {
  const v = env[key]?.trim();
  if (!v) return fallback;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}
