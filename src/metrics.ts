import type { DeliveryAdapter, DeliveryStatus } from "./history.js";

const METRIC_NAME = "server_reminder_feishu_deliveries_total";

export class GatewayMetrics {
  private readonly startedAtSeconds: number;
  private readonly deliveryCounters = new Map<string, number>();

  constructor(startedAtSeconds = Math.floor(Date.now() / 1000)) {
    this.startedAtSeconds = startedAtSeconds;
  }

  recordDelivery(adapter: DeliveryAdapter, status: DeliveryStatus): void {
    const key = `${adapter}:${status}`;
    this.deliveryCounters.set(key, (this.deliveryCounters.get(key) ?? 0) + 1);
  }

  render(nowSeconds: number, activeRateLimitSources: number): string {
    const lines = [
      "# HELP server_reminder_feishu_uptime_seconds Process uptime in seconds.",
      "# TYPE server_reminder_feishu_uptime_seconds gauge",
      `server_reminder_feishu_uptime_seconds ${Math.max(0, nowSeconds - this.startedAtSeconds)}`,
      "# HELP server_reminder_feishu_rate_limit_active_sources Sources currently tracked by the rate limiter.",
      "# TYPE server_reminder_feishu_rate_limit_active_sources gauge",
      `server_reminder_feishu_rate_limit_active_sources ${activeRateLimitSources}`,
      "# HELP server_reminder_feishu_deliveries_total Delivery attempts by adapter and outcome.",
      "# TYPE server_reminder_feishu_deliveries_total counter",
    ];
    for (const adapter of ["server-ssl", "generic", "alertmanager", "grafana", "sentry", "test"] as const) {
      for (const status of ["delivered", "duplicate", "failed", "rate_limited"] as const) {
        const value = this.deliveryCounters.get(`${adapter}:${status}`) ?? 0;
        lines.push(`${METRIC_NAME}{adapter="${adapter}",outcome="${status}"} ${value}`);
      }
    }
    return `${lines.join("\n")}\n`;
  }
}
