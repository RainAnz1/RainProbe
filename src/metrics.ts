import type { DeliveryAdapter, DeliveryStatus } from "./history.js";
import { FEISHU_REQUEST_OUTCOMES, type FeishuRequestOutcome } from "./feishu.js";

const METRIC_NAME = "server_reminder_feishu_deliveries_total";
const DURATION_BUCKETS_SECONDS = [0.1, 0.25, 0.5, 1, 2.5, 5, 10] as const;

export class GatewayMetrics {
  private readonly startedAtSeconds: number;
  private readonly deliveryCounters = new Map<string, number>();
  private readonly feishuRequestCounters = new Map<FeishuRequestOutcome, number>();
  private readonly feishuDurationBuckets = DURATION_BUCKETS_SECONDS.map(() => 0);
  private feishuDurationCount = 0;
  private feishuDurationSumSeconds = 0;
  private circuitRejections = 0;

  constructor(startedAtSeconds = Math.floor(Date.now() / 1000)) {
    this.startedAtSeconds = startedAtSeconds;
  }

  recordDelivery(adapter: DeliveryAdapter, status: DeliveryStatus): void {
    const key = `${adapter}:${status}`;
    this.deliveryCounters.set(key, (this.deliveryCounters.get(key) ?? 0) + 1);
  }

  recordFeishuRequest(outcome: FeishuRequestOutcome, durationMilliseconds: number): void {
    this.feishuRequestCounters.set(outcome, (this.feishuRequestCounters.get(outcome) ?? 0) + 1);
    const durationSeconds = Math.max(0, durationMilliseconds) / 1_000;
    this.feishuDurationCount += 1;
    this.feishuDurationSumSeconds += durationSeconds;
    DURATION_BUCKETS_SECONDS.forEach((upperBound, index) => {
      if (durationSeconds <= upperBound) this.feishuDurationBuckets[index]! += 1;
    });
  }

  recordCircuitRejection(): void {
    this.circuitRejections += 1;
  }

  render(nowSeconds: number, activeRateLimitSources: number, openCircuitRoutes = 0): string {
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
    lines.push(
      "# HELP server_reminder_feishu_feishu_requests_total Actual Feishu requests by fixed outcome.",
      "# TYPE server_reminder_feishu_feishu_requests_total counter",
    );
    for (const outcome of FEISHU_REQUEST_OUTCOMES) {
      lines.push(`server_reminder_feishu_feishu_requests_total{outcome="${outcome}"} ${this.feishuRequestCounters.get(outcome) ?? 0}`);
    }
    lines.push(
      "# HELP server_reminder_feishu_feishu_request_duration_seconds Actual Feishu request duration.",
      "# TYPE server_reminder_feishu_feishu_request_duration_seconds histogram",
    );
    DURATION_BUCKETS_SECONDS.forEach((upperBound, index) => {
      lines.push(`server_reminder_feishu_feishu_request_duration_seconds_bucket{le="${upperBound}"} ${this.feishuDurationBuckets[index]}`);
    });
    lines.push(
      `server_reminder_feishu_feishu_request_duration_seconds_bucket{le="+Inf"} ${this.feishuDurationCount}`,
      `server_reminder_feishu_feishu_request_duration_seconds_sum ${this.feishuDurationSumSeconds}`,
      `server_reminder_feishu_feishu_request_duration_seconds_count ${this.feishuDurationCount}`,
      "# HELP server_reminder_feishu_circuit_rejections_total Deliveries rejected by an open Feishu route circuit.",
      "# TYPE server_reminder_feishu_circuit_rejections_total counter",
      `server_reminder_feishu_circuit_rejections_total ${this.circuitRejections}`,
      "# HELP server_reminder_feishu_circuit_open_routes Feishu routes whose circuit is currently open or probing.",
      "# TYPE server_reminder_feishu_circuit_open_routes gauge",
      `server_reminder_feishu_circuit_open_routes ${openCircuitRoutes}`,
    );
    return `${lines.join("\n")}\n`;
  }
}
